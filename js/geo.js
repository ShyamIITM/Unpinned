// Offline place lookup: finds the nearest named place to a GPS position.
// Data: GeoNames (CC BY 4.0), loaded only when a photo has GPS data.
let index = null;
const regions = typeof Intl !== "undefined" && Intl.DisplayNames ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

async function load() {
  if (index) return index;
  index = (async () => {
    const text = await (await fetch(new URL("../data/places.txt", import.meta.url))).text();
    const grid = new Map(), list = [];
    for (const line of text.split("\n")) {
      const [name, cc, la, lo] = line.split("|");
      const p = { name, cc, lat: la / 100, lon: lo / 100 };
      list.push(p);
      const key = Math.floor(p.lat) + "," + Math.floor(p.lon);
      (grid.get(key) || grid.set(key, []).get(key)).push(p);
    }
    return grid;
  })();
  return index;
}

export function km(a, b, c, d) {
  const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}

export async function nearestPlace(lat, lon) {
  try {
    const grid = await load();
    let best = null, bd = Infinity;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const p of grid.get((Math.floor(lat) + i) + "," + (Math.floor(lon) + j)) || []) {
        const d = km(lat, lon, p.lat, p.lon); if (d < bd) { bd = d; best = p; }
      }
    }
    if (!best || bd > 150) return null;
    let country = best.cc; try { country = regions?.of(best.cc) || best.cc; } catch {}
    return { name: best.name, country, km: bd };
  } catch { return null; }
}
