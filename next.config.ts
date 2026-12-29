import type { NextConfig } from "next";

// Contentful 이미지는 ContentfulImage의 loader가 Contentful Images API로 직접 변환한다.
// images.remotePatterns에 images.ctfassets.net을 다시 추가하면 예전 /_next/image 주소로
// 오는 요청까지 Vercel 이미지 변환 사용량에 잡히므로 추가하지 않는다.
const nextConfig: NextConfig = {};

export default nextConfig;
