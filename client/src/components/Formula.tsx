import { useMemo } from "react";
import katex from "katex";

interface Props {
  tex: string;
  display?: boolean;
  className?: string;
}

// Renders a LaTeX string with KaTeX. Colors in the TeX (\textcolor) are kept;
// everything else inherits the surrounding text color, so the formula reads
// correctly in both light and dark themes.
//
// Accessibility: KaTeX's "htmlAndMathml" output emits a semantic <math> tree
// (visually hidden by katex.css, but exposed to assistive tech) alongside the
// visual markup, which is marked aria-hidden. Screen readers therefore read the
// real MathML expression. We deliberately set NO aria-label on the wrapper — an
// aria-label would override that accessible name and make screen readers
// announce the raw LaTeX source instead of the MathML.
export default function Formula({ tex, display = true, className }: Props) {
  const html = useMemo(
    () =>
      katex.renderToString(tex, {
        displayMode: display,
        throwOnError: false,
        output: "htmlAndMathml",
      }),
    [tex, display],
  );
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
