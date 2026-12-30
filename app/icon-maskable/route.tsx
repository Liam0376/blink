import { ImageResponse } from "next/og";

export async function GET() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#23205f" }}>
        <svg width="512" height="512" viewBox="0 0 512 512">
          <rect x="184" y="236" width="36" height="100" rx="18" fill="#8b88e8" />
          <rect x="238" y="176" width="36" height="160" rx="18" fill="#ffffff" />
          <rect x="292" y="216" width="36" height="120" rx="18" fill="#c9c6ff" />
        </svg>
      </div>
    ),
    { width: 512, height: 512 }
  );
}
