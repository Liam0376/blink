import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

// Full-bleed opaque icon (OS masks). Three indigo bars = Blink mark.
export default function Icon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#23205f" }}>
        <svg width="512" height="512" viewBox="0 0 512 512">
          <rect x="152" y="220" width="48" height="132" rx="24" fill="#8b88e8" />
          <rect x="232" y="140" width="48" height="212" rx="24" fill="#ffffff" />
          <rect x="312" y="196" width="48" height="156" rx="24" fill="#c9c6ff" />
        </svg>
      </div>
    ),
    { ...size }
  );
}
