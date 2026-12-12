import { useEffect, useState, type ComponentProps } from "react";

type DiffModule = typeof import("../diff-view");
let loaded: DiffModule | undefined;

// Show the diff as soon as its grammar chunk arrives. A Suspense fallback
// keeps even a locally cached first diff on the loading screen for ~300 ms.
export function DiffView(props: ComponentProps<DiffModule["DiffView"]>) {
  const [view, setView] = useState(loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (view) return;
    let active = true;
    void import("../diff-view").then(
      (module) => {
        loaded = module;
        if (active) setView(module);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [view]);
  if (failed)
    return (
      <p role="alert">
        Could not open changes. <a href="">Reload</a>
      </p>
    );
  if (!view) return <p role="status">Opening changes…</p>;
  return <view.DiffView {...props} />;
}
