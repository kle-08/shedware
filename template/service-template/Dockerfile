# PAI service image. Node base; installs deps only if the app added a package.json.
# The build runs inside rootless podman (sandboxed — no host-fs/secret access).
FROM docker.io/library/node:20-alpine
WORKDIR /app
COPY . .
# Install prod deps when the app declares them; skip for the dep-free starter.
RUN if [ -f package.json ]; then npm install --omit=dev --no-audit --no-fund; fi
EXPOSE 8080
CMD ["node", "server.js"]
