import { Suspense, lazy } from "react";

const Program = lazy(() =>
  import("./GenerativeUiProgram.tsx").then((module) => ({ default: module.GenerativeUiProgram })),
);

interface Props {
  code: string;
  streaming: boolean;
  onSendMessage?: (text: string) => void;
  onOpenUrl?: (url: string) => void;
}

/**
 * Lazy boundary for generated UI: the OpenUI renderer is ~1.5 MB and most chats never
 * produce a program, so it loads the first time a message contains one.
 */
export function GenerativeUi(props: Props) {
  return (
    <Suspense fallback={<div className="genui genui-pending" aria-hidden="true" />}>
      <Program {...props} />
    </Suspense>
  );
}
