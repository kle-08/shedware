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

/**
 * Is a Dockerfile from before the OS wrote them the starter's own, untouched but for the port? Then the OS's
 * image holds all that one did. Any other one installed or started something the new image may not have.
 */
export const oldDockerfileIsPlain = (text: string): boolean => {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const plain = [
    /^FROM docker\.io\/library\/node:20-alpine$/,
    /^WORKDIR \/app$/,
    /^COPY \. \.$/,
    /^RUN if \[ -f package\.json \]; then npm install --omit=dev --no-audit --no-fund; fi$/,
    /^EXPOSE \d+$/,
    /^CMD \["node", "server\.js"\]$/,
  ];
  return lines.length === plain.length && plain.every((re, i) => re.test(lines[i]));
};

/** The version after every one in use: `localhost/pai-<id>:<n>` of the running image and of the builds that wait. */
export const versionAfter = (images: Array<string | null | undefined>): string =>
  String(Math.max(0, ...images.map((image) => Number(String(image || "").match(/:(\d+)$/)?.[1] || 0))) + 1);

/** What the owner is shown: `name@version`, those the service asks for itself and those they bring along. */
/** `noScript`: those installed without running the install script they have (it may have built or fetched a part). */
export type ServicePackages = { direct: string[]; indirect: string[]; system: string[]; noScript?: string[] };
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

/** A package name as the registry has it, and a plain version: nothing that changes what an address means. */
const NAME = /^(@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$/; // old packages have capitals
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/**
 * Why this lock file may not be installed, one line per package; empty when it may.
 *
 * The lock file can come from the build agent (the one stored with the source is in its worktree), and npm
 * installs what `resolved` says. So each entry must name, letter for letter, THE address the registry serves
 * that name and version at: the card then shows what is installed. A check of how the address starts was not
 * enough: ".../ms/-/../../other/-/other-1.0.0.tgz" starts right and is another package (seen installed, 2026-12-27).
 */
export const lockProblems = (lock: any): string[] => {
  const all = entries(lock);
  if (!all.length) return ["package-lock.json holds no packages"];
  return all.flatMap(([path, e]) => {
    if (!path) return []; // the service itself
    const name = nameOf(path, e);
    if (e.link || !path.includes("node_modules/")) return [`${path}: a local folder as a package; put the code in the service itself`];
    if (!NAME.test(name) || !VERSION.test(String(e.version || "")))
      return [`${path}: not a package name and version (${name}@${e.version})`];
    // Shipped inside another package's archive: it has no address of its own. Only inside another package.
    if (e.inBundle)
      return /node_modules\/.+\/node_modules\//.test(path) ? [] : [`${name}: marked as bundled, but it is in no other package`];
    const address = `${NPM_REGISTRY}${name}/-/${name.split("/").pop()}-${e.version}.tgz`;
    if (e.resolved !== address)
      return [
        `${name}@${e.version}: must come from ${address}, not from ${String(e.resolved || "nowhere").slice(0, 200)}; delete package-lock.json and name a published version`,
      ];
    return /^sha512-[A-Za-z0-9+/]+=*$/.test(String(e.integrity || "")) ? [] : [`${name}: has no sha512 integrity hash`];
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
  const noScript = unrunScripts(lock);
  return {
    direct: [...direct].sort(),
    indirect: [...indirect].filter((x) => !direct.has(x)).sort(),
    system: [...system].sort(),
    ...(noScript.length ? { noScript } : {}),
  };
};

/** Installed packages whose install script was not run: for the owner's card, and for the agent when its service does not start. */
export const unrunScripts = (lock: any): string[] => [
  ...new Set(
    entries(lock)
      .filter(([path, e]) => path && !e.dev && e.hasInstallScript && fits(e.os, "linux") && fits(e.cpu, process.arch))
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
