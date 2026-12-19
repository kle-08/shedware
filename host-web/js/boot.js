// Kernel entry point. index.html loads THIS (not the presentation directly); the kernel
// decides which presentation version is active, boots it, and guards the boot with a
// health-check + auto-revert + safe-mode. See docs/design/shell-self-update.md (S5 Phase 2).
import { OS } from "./kernel.js";
OS.boot();
