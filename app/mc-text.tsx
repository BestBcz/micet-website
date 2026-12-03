import { Fragment } from "react";
import { splitMcText } from "@/lib/mc-glyphs";

// Renders tag strings with exact Minecraft 1.7–1.8 Unifont pixel glyphs for special symbols,
// keeping native text selectable and screen-reader accessible while preventing OS/Emoji drift.
export function McText({ text }: { text: string }) {
  const segments = splitMcText(text);
  if (segments.length === 1 && segments[0].type === "text") {
    return <>{text}</>;
  }

  return (
    <>
      {segments.map((segment, index) => {
        if (segment.type === "text") {
          return <Fragment key={index}>{segment.value}</Fragment>;
        }
        return (
          <span key={index} className="mc-glyph-box">
            <svg
              className="mc-glyph"
              viewBox={`0 0 ${segment.glyph.w} 16`}
              width={segment.glyph.w}
              height={16}
              fill="currentColor"
              shapeRendering="crispEdges"
              aria-hidden="true"
              focusable="false"
            >
              <path d={segment.glyph.d} />
            </svg>
            <span className="mc-glyph-sr">{segment.char}</span>
          </span>
        );
      })}
    </>
  );
}
