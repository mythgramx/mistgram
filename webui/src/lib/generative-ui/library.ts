import { defineAction } from "@openuidev/react-lang";
import { library as intelligentUiLibrary } from "@openuidev/intelligent-ui-library";
import { z } from "zod/v4";
import { MapView } from "./map.tsx";

/**
 * The component library the model composes answers from: the OpenUI Intelligent UI
 * primitives (layout, text, inputs, charts, tables, media, drawing, 59 @functions) plus
 * what only Mistgram offers, a keyless OpenStreetMap view and copying to the clipboard.
 *
 * This file is the single source of truth for both the renderer and the generated system
 * prompt (`npm run gen:ui-prompt`). Keep it free of CSS imports and browser globals so the
 * prompt generator can import it in Node.
 */
export const CopyToClipboard = defineAction({
  name: "CopyToClipboard",
  description: "Copy text to the clipboard, e.g. a list built with @Join",
  params: z.object({ text: z.string() }),
});

export const library = intelligentUiLibrary.extend({
  components: { add: [MapView] },
  actions: { add: [CopyToClipboard] },
});
