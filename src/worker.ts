import start from "@tanstack/react-start/server-entry";
import { accounts, type Bindings } from "./dominios";

// biome-ignore lint/performance/noBarrelFile: Cloudflare finds the room class here.
export { Sala } from "./sala";

export default {
  fetch(request: Request, env: Bindings) {
    if (new URL(request.url).pathname.startsWith("/api/dominios/")) {
      return accounts(request, env);
    }
    return start.fetch(request);
  },
};
