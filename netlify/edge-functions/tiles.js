// Proxies CARTO basemap tiles so the API key stays on the server.
// Needs CARTO_KEY in the Netlify environment variables (Functions scope).
const TILE_PATH =
  /^\/tiles\/(light_all|dark_all)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})(@2x)?\.png$/;

export default async (request) => {
  const match = new URL(request.url).pathname.match(TILE_PATH);
  if (!match) return new Response("Not found", { status: 404 });

  const key = Netlify.env.get("CARTO_KEY");
  if (!key) {
    console.error("CARTO_KEY is not set");
    return new Response("Tile service not configured", { status: 500 });
  }

  const [, style, z, x, y, retina = ""] = match;
  const upstream = await fetch(
    `https://basemaps.cartocdn.com/${style}/${z}/${x}/${y}${retina}.png?key=${encodeURIComponent(key)}`,
    // The key only serves requests that come from this website.
    { headers: { Referer: "https://speedtest-servers.devjugal.com/" } },
  );

  if (!upstream.ok) {
    console.error(`CARTO returned ${upstream.status}`);
    return new Response("Tile unavailable", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }

  return new Response(upstream.body, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control":
        upstream.headers.get("Cache-Control") ?? "public, max-age=3600",
    },
  });
};

export const config = { path: "/tiles/*", method: "GET", cache: "manual" };
