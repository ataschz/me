import start from "@tanstack/react-start/server-entry";

// Caudillos was born here and now has its own address.
const CAUDILLOS = "https://caudillos.xyz";
const MOVED = new Map([
  ["/dominios", "/"],
  ["/dominios.html", "/"],
  ["/dominios/", "/"],
  ["/dominios/panel", "/panel"],
]);

export default {
  fetch(request: Request) {
    const { pathname, search } = new URL(request.url);
    const place = MOVED.get(pathname);
    if (place) {
      return Response.redirect(CAUDILLOS + place + search, 301);
    }
    // Pages of the game that stayed open show this to whoever plays.
    if (pathname.startsWith("/api/dominios/")) {
      return Response.json(
        { error: "El juego se mudó a caudillos.xyz. Entrá ahí para seguir." },
        { status: 410 }
      );
    }
    return start.fetch(request);
  },
};
