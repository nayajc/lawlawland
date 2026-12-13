'use client';

import Image, { type ImageLoaderProps, type ImageProps } from 'next/image';

// Contentful Images API로 리사이즈/포맷 변환을 맡겨 Vercel Image Optimization 사용량을 쓰지 않는다.
// https://www.contentful.com/developers/docs/references/images-api/
function contentfulLoader({ src, width, quality }: ImageLoaderProps) {
  const url = new URL(src.startsWith('//') ? `https:${src}` : src);
  url.searchParams.set('w', String(Math.min(width, 4000)));
  url.searchParams.set('q', String(quality ?? 75));
  url.searchParams.set('fm', 'webp');
  return url.toString();
}

export default function ContentfulImage(props: Omit<ImageProps, 'loader'>) {
  return <Image {...props} loader={contentfulLoader} />;
}
