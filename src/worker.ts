import start from "@tanstack/react-start/server-entry";
import { accounts, type Bindings } from "./dominios";

export default {
  fetch(request: Request, env: Bindings) {
    if (new URL(request.url).pathname.startsWith("/api/dominios/")) {
      return accounts(request, env);
    }
    return start.fetch(request);
  },
};
