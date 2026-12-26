import type { ExecutionContext } from "@cloudflare/workers-types";
import start from "@tanstack/react-start/server-entry";
import { keepCopy } from "./copias";
import { accounts, type Bindings } from "./dominios";

// biome-ignore lint/performance/noBarrelFile: Cloudflare finds these classes here.
export { Batalla } from "./batalla";
export { Mundo } from "./mundo";
export { Sala } from "./sala";

export default {
  fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith("/api/dominios/")) {
      return accounts(request, env, ctx);
    }
    return start.fetch(request);
  },
  scheduled(_event: unknown, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(keepCopy(env));
  },
};
