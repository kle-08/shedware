// What is installed into a custom service's image, and how. The OS writes the Dockerfile and runs the install
// (issue #145): the build agent only names what it needs, npm packages in package.json and system packages under
// [image] in service.toml. A Dockerfile of the agent's own could run any package's install script, from any
// place, with the network on.
//   1. The versions are resolved into package-lock.json (services.mjs `lockPackages`), which is kept with the
//      service's source: the same source installs the same packages.
//   2. The lock file is checked: every package comes from the npm registry, under its own name, with a hash.
//   3. `npm ci` installs exactly that, with install scripts off, before any file of the agent's but package.json
//      is in the image. Nothing runs after they are.
// Pure: no container is started here.
export const SERVICE_BASE = "docker.io/library/node:24-alpine";
export const NPM_REGISTRY = "https://registry.npmjs.org/";
export const NPM_FLAGS = ["--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", `--registry=${NPM_REGISTRY}`];
/** Never copied into the image: what the OS makes itself, and a file that would steer npm. */
export const IMAGE_IGNORE = "node_modules\n**/node_modules\n.git\n.npmrc\n";

/** What the owner is shown: `name@version`, those the service asks for itself and those they bring along. */
export type ServicePackages = { direct: string[]; indirect: string[]; system: string[] };
type LockEntry = {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
  dev?: boolean;
  os?: string[];
  cpu?: string[];
  hasInstallScript?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

/** `[image] packages = ["ffmpeg"]` in service.toml: packages of the base image's own distribution (Alpine). */
export const systemPackages = (toml: string): string[] => {
  const section = (toml.split(/^\s*\[image\]\s*$/m)[1] || "").split(/\n\s*\[[^\]\n]+\]\s*(?:\n|$)/)[0];
  const list = section.match(/^\s*packages\s*=\s*\[([^\]]*)\]/m)?.[1] || "";
  return [
    ...new Set(
      list
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean),
    ),
  ];
};
/** Names the package manager may be given; an option, an address or a file is none. */
export const badSystemPackages = (names: string[]): string[] => names.filter((n) => !/^[a-z0-9][a-z0-9+._-]{0,63}$/.test(n));

export const serviceDockerfile = ({ npm, system, port }: { npm: boolean; system: string[]; port: number }): string =>
  [
    `FROM ${SERVICE_BASE}`,
    "WORKDIR /app",
    ...(system.length ? [`RUN apk add --no-cache ${system.join(" ")}`] : []),
    ...(npm ? ["COPY package.json package-lock.json ./", `RUN npm ci ${NPM_FLAGS.join(" ")}`] : []),
    "COPY . .",
    `ENV PORT=${port}`,
    'CMD ["node", "server.js"]',
    "",
  ].join("\n");

const entries = (lock: any): Array<[string, LockEntry]> => Object.entries((lock?.packages || {}) as Record<string, LockEntry>);
const nameOf = (path: string, e: LockEntry) => e.name || path.split("node_modules/").pop() || path;
const fits = (list: string[] | undefined, here: string) =>
  !list?.length || (list.some((x) => !x.startsWith("!")) ? list.includes(here) : !list.includes("!" + here));

/** Why this lock file may not be installed, one line per package; empty when it may. */
export const lockProblems = (lock: any): string[] => {
  const all = entries(lock);
  if (!all.length) return ["package-lock.json holds no packages"];
  return all.flatMap(([path, e]) => {
    if (!path || e.inBundle) return []; // the service itself; a package shipped inside another one's archive
    const name = nameOf(path, e);
    if (e.link || !path.includes("node_modules/")) return [`${path}: a local folder as a package; put the code in the service itself`];
    if (!String(e.resolved || "").startsWith(`${NPM_REGISTRY}${name}/-/`))
      return [`${name}: does not come from the npm registry (${e.resolved || "no address"}); use a published version`];
    return e.integrity ? [] : [`${name}: has no integrity hash`];
  });
};

/** The packages an install of this lock file puts in the image (not another system's builds, not the dev ones). */
export const packagesOf = (lock: any, system: string[] = []): ServicePackages => {
  const root: LockEntry = lock?.packages?.[""] || {};
  const asked = new Set([...Object.keys(root.dependencies || {}), ...Object.keys(root.optionalDependencies || {})]);
  const direct = new Set<string>();
  const indirect = new Set<string>();
  for (const [path, e] of entries(lock)) {
    if (!path || e.dev || !fits(e.os, "linux") || !fits(e.cpu, process.arch)) continue;
    const id = `${nameOf(path, e)}@${e.version}`;
    (path.startsWith("node_modules/") && asked.has(path.slice("node_modules/".length)) ? direct : indirect).add(id);
  }
  return { direct: [...direct].sort(), indirect: [...indirect].filter((x) => !direct.has(x)).sort(), system: [...system].sort() };
};

/** Installed packages whose install script was not run, for the agent when its service does not start. */
export const unrunScripts = (lock: any): string[] => [
  ...new Set(
    entries(lock)
      .filter(([path, e]) => path && !e.dev && e.hasInstallScript)
      .map(([path, e]) => nameOf(path, e)),
  ),
];

const bare = (id: string) => id.replace(/(.)@[^@]*$/, "$1");
/** The packages `next` has and `prev` had not, by name: a new version of a known one is not listed. */
export const addedPackages = (prev: Partial<ServicePackages> | undefined, next: Partial<ServicePackages> | undefined): string[] => {
  const had = new Set([...(prev?.direct || []), ...(prev?.indirect || [])].map(bare));
  const hadSystem = new Set(prev?.system || []);
  return [
    ...[...(next?.direct || []), ...(next?.indirect || [])].filter((id) => !had.has(bare(id))),
    ...(next?.system || []).filter((n) => !hadSystem.has(n)),
  ];
};
