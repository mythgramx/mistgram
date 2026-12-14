import type { ProviderDef } from "./types.ts";
import openrouter from "./openrouter.ts";
import groq from "./groq.ts";
import nvidia from "./nvidia.ts";
import fireworks from "./fireworks.ts";
import ollama_cloud from "./ollama_cloud.ts";
import local from "./local.ts";
import opencode_zen from "./opencode_zen.ts";
import aihubmix from "./aihubmix.ts";
import blueclaw from "./blueclaw.ts";
import requesty from "./requesty.ts";
import unorouter from "./unorouter.ts";
import vercel_ai_gateway from "./vercel_ai_gateway.ts";
import zenmux from "./zenmux.ts";
import kilo_code from "./kilo_code.ts";
import chutes from "./chutes.ts";
import cohere from "./cohere.ts";
import mistral from "./mistral.ts";
import cerebras from "./cerebras.ts";
import sambanova from "./sambanova.ts";
import huggingface from "./huggingface.ts";
import pollinations from "./pollinations.ts";
import z_ai from "./z_ai.ts";
import siliconflow from "./siliconflow.ts";
import airforce from "./airforce.ts";
import inceptionlabs from "./inceptionlabs.ts";
import deepseek from "./deepseek.ts";
import routeway from "./routeway.ts";
import opentyphoon from "./opentyphoon.ts";
import sarvam from "./sarvam.ts";
import sealion from "./sealion.ts";
import openadapter from "./openadapter.ts";
import xkiro from "./xkiro.ts";
import apinex from "./apinex.ts";
import cline from "./cline.ts";
import tokenharbor from "./tokenharbor.ts";
import commandcode from "./commandcode.ts";
import codecraftapi from "./codecraftapi.ts";

/** All built-in OpenAI-compatible providers, one file each. */
export const BUILTIN_PROVIDERS: ProviderDef[] = [
  openrouter,
  groq,
  nvidia,
  fireworks,
  ollama_cloud,
  local,
  opencode_zen,
  aihubmix,
  blueclaw,
  requesty,
  unorouter,
  vercel_ai_gateway,
  zenmux,
  kilo_code,
  chutes,
  cohere,
  mistral,
  cerebras,
  sambanova,
  huggingface,
  pollinations,
  z_ai,
  siliconflow,
  airforce,
  inceptionlabs,
  deepseek,
  routeway,
  opentyphoon,
  sarvam,
  sealion,
  openadapter,
  xkiro,
  apinex,
  cline,
  tokenharbor,
  commandcode,
  codecraftapi,
];

const byId = new Map(BUILTIN_PROVIDERS.map((p) => [p.id, p]));

export function getProviderDef(id: string): ProviderDef | undefined {
  return byId.get(id);
}

export function isBuiltinProvider(id: string): boolean {
  return byId.has(id);
}
