import { defineComponent } from "@openuidev/react-lang";
import { z } from "zod/v4";

const PAD = [0.02, 0.01, 0.005, 0.0025] as const;

function embedUrl(lat: number, lon: number, zoom: number): string {
  const d = PAD[Math.min(3, Math.max(0, Math.round(zoom)))];
  const bbox = [lon - d, lat - d / 2, lon + d, lat + d / 2].map((n) => n.toFixed(5)).join(",");
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat.toFixed(5)},${lon.toFixed(5)}`;
}

/**
 * A place on a map. OpenStreetMap's embed needs no key and no tile account, so a generated
 * answer can show a real map with no provider configuration.
 */
export const MapView = defineComponent({
  name: "Map",
  description:
    "A small OpenStreetMap map centred on one place, with a marker. Use coordinates the user or a tool gave in this conversation: never guess them. height is in pixels (default 240).",
  props: z.object({
    lat: z.number().min(-85).max(85).describe("Latitude in decimal degrees"),
    lon: z.number().min(-180).max(180).describe("Longitude in decimal degrees"),
    label: z.string().optional().describe("Place name, shown above the map and as the link title"),
    zoom: z.number().min(0).max(3).optional().describe("0 world … 3 street level (default 1)"),
    height: z.number().min(120).max(520).optional().describe("Height in pixels (default 240)"),
  }),
  component: ({ props }) => {
    const zoom = props.zoom ?? 1;
    return (
      <figure className="genui-map">
        {props.label ? <figcaption className="genui-map-label">{props.label}</figcaption> : null}
        <iframe
          className="genui-map-frame"
          src={embedUrl(props.lat, props.lon, zoom)}
          style={{ height: props.height ?? 240 }}
          title={props.label ?? `Map at ${props.lat}, ${props.lon}`}
          loading="lazy"
          referrerPolicy="no-referrer"
        />
        <a
          className="genui-map-link"
          href={`https://www.openstreetmap.org/?mlat=${props.lat}&mlon=${props.lon}#map=${10 + zoom * 4}/${props.lat}/${props.lon}`}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open in OpenStreetMap
        </a>
      </figure>
    );
  },
});
