import { Suspense, lazy } from "react";

const Program = lazy(() =>
  import("./GenerativeUiProgram.tsx").then((module) => ({ default: module.GenerativeUiProgram })),
);

interface Props {
  code: string;
  streaming: boolean;
  onSendMessage?: (text: string) => void;
  onOpenUrl?: (url: string) => void;
  stateKey?: string;
}

/**
 * Lazy boundary for generated UI: the OpenUI renderer is ~1.5 MB and most chats never
 * produce a program, so it loads the first time a message contains one.
 */
export function GenerativeUi({ code, streaming, stateKey, ...rest }: Props) {
  // An HtmlView is a whole document in a sandboxed iframe, so every chunk would reload it.
  // Wait for the fence to close: the page runs once, complete.
  const held = streaming && /HtmlView\s*\(/.test(code);
  return (
    <Suspense fallback={<div className="genui genui-pending" aria-hidden="true" />}>
      {held ? (
        <div className="genui genui-pending" aria-hidden="true" />
      ) : (
        <Program code={code} streaming={streaming} stateKey={stateKey} {...rest} />
      )}
    </Suspense>
  );
}
