import { ImageResponse } from "next/og";

export async function GET() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#23205f" }}>
        <svg width="192" height="192" viewBox="0 0 512 512">
          <rect x="152" y="220" width="48" height="132" rx="24" fill="#8b88e8" />
          <rect x="232" y="140" width="48" height="212" rx="24" fill="#ffffff" />
          <rect x="312" y="196" width="48" height="156" rx="24" fill="#c9c6ff" />
        </svg>
      </div>
    ),
    { width: 192, height: 192 }
  );
}
