import { stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { requireAbsolute, humanBytes } from "../../util/fs.ts";
import { voiceManager } from "../../voice/index.ts";

export const schema = z.object({
  speech: z.string().min(1).describe("The text to convert into speech."),
  output_directory: z
    .string()
    .min(1)
    .describe(
      "The absolute directory where the generated audio file will be saved (e.g. /home/user/project/audio). Relative paths are rejected.",
    ),
});

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

export const generateSpeech = defineTool({
  name: "generate_speech",
  description:
    "Generate spoken audio from text with the local Piper text-to-speech engine and save the WAV file to the given absolute output directory. The audio is also shown to the user in the chat, where it plays automatically. Use the user's own words for narration, summaries, or any request to hear something read aloud; keep the text plain (no markdown or code).",
  schema,
  async execute(args, ctx) {
    const directory = requireAbsolute(args.output_directory, "output_directory");
    const info = await stat(directory).catch(() => null);
    if (info && !info.isDirectory()) {
      return fail(`${directory} is a file, not a directory. Pass an absolute directory path.`);
    }

    try {
      const clip = await voiceManager.speak({
        text: args.speech,
        outputDirectory: directory,
        signal: ctx.signal,
      });
      ctx.emit?.({
        type: "speech",
        id: clip.id,
        mode: "tool",
        url: clip.url,
        path: clip.path,
        text: clip.text,
        voice: clip.voice,
        durationMs: clip.durationMs,
        sizeBytes: clip.sizeBytes,
        autoPlay: clip.autoPlay,
        ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
      });

      const duration = clip.durationMs > 0 ? `${seconds(clip.durationMs)} of audio` : "audio";
      return ok(
        [
          `Generated ${duration} (${humanBytes(clip.sizeBytes)}) with the Piper voice ${clip.voice}.`,
          `File: ${clip.path}`,
          "The player is attached to this turn in the chat, so the user can listen again or download it.",
        ].join("\n"),
      );
    } catch (err) {
      return fail((err as Error).message);
    }
  },
});
