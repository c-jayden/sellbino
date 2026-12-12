'use client';

import { useId } from 'react';

// 箱盖两条短边的投影为 (328,187) 和 (305,174)，侧棱近乎竖直。
// 以扫描板与箱盖前沿的交点为原点，板框、刻度、纸箱裁切和光线共用同一坐标系。
const slope = 0.57;
const plane = `matrix(1 ${slope} -.012 1 1084 344)`;
// 两个向量沿箱盖横边和侧棱延伸，左下方保留纸箱实物。
const front = `M 1084 344 l -1200 ${-1200 * slope} V 1344 H 1072 Z`;
const seam = 'M -315 0 H 0 V 442';

export function ParcelScan() {
  const id = useId();

  return (
    <svg
      aria-hidden="true"
      viewBox="-120 -136 1776 1184"
      className="pointer-events-none absolute -right-[4%] w-[49%] select-none dark:brightness-[0.78] @min-[550px]:w-[46%] [@media(max-height:500px)]:max-w-60"
      fill="none"
    >
      <defs>
        <linearGradient id={`${id}-glass`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#99dcff" stopOpacity=".8" />
          <stop offset=".27" stopColor="#2f91ff" stopOpacity=".34" />
          <stop offset=".54" stopColor="#156aff" stopOpacity=".26" />
          <stop offset=".84" stopColor="#0857e5" stopOpacity=".62" />
          <stop offset="1" stopColor="#68d8ff" stopOpacity=".84" />
        </linearGradient>
        <linearGradient id={`${id}-edge`} x1="0" y1="0" x2="0.3" y2="1">
          <stop stopColor="#2355de" />
          <stop offset=".26" stopColor="#208cff" />
          <stop offset=".53" stopColor="#124ce0" />
          <stop offset=".92" stopColor="#318dff" />
          <stop offset="1" stopColor="#86eaff" />
        </linearGradient>
        <linearGradient id={`${id}-lid`} x1="0" y1="0" x2="0.4" y2="1">
          <stop stopColor="#8acfff" />
          <stop offset=".58" stopColor="#146fff" />
          <stop offset="1" stopColor="#0046eb" />
        </linearGradient>
        <linearGradient id={`${id}-side`} x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#0d9cff" />
          <stop offset=".55" stopColor="#0758e4" />
          <stop offset="1" stopColor="#0929ae" />
        </linearGradient>
        <clipPath id={`${id}-front`}>
          <path className="sb-scan-slide" d={front} />
        </clipPath>
      </defs>

      <path stroke="#326bff" strokeWidth="4" opacity=".7" d="M -48 892 L 1584 332 M -48 954 L 1584 394" />
      <path d="M 260 784 L 590 953 L 1310 709 L 980 535 Z" fill="#091b51" opacity=".28" style={{ filter: 'blur(24px)' }} />

      {/* 透过玻璃看到的箱体，固定在轨道上。 */}
      <g stroke="#b4f4ff" strokeWidth="4" strokeLinejoin="round">
        <path d="M 484 257 L 1001 92 Q 1008 90 1014 93 L 1308 261 Q 1314 265 1306 267 L 745 460 Z" fill={`url(#${id}-lid)`} />
        <path d="M 745 460 L 1306 267 Q 1313 265 1314 281 V 373 Q 1314 379 1307 383 L 1306 698 Q 1306 708 1296 711 L 740 900 Z" fill={`url(#${id}-side)`} />
        <path d="M 625 318 L 1111 147 L 1190 191 L 700 364 Z" fill="#0d46d8" fillOpacity=".68" />
        <path d="M 750 568 L 1314 376 M 750 466 L 1312 276 M 746 888 L 1303 698" />
        <path d="M 1008 90 L 1005 539 L 1306 708 M 1005 539 L 740 627" strokeOpacity=".3" />
      </g>

      <g className="sb-scan-slide">
        <g transform={plane}>
          <rect x="-480" y="-114" width="726" height="554" rx="22" stroke="#123dba" strokeWidth="13" />
          <rect x="-486" y="-108" width="726" height="554" rx="22" fill={`url(#${id}-glass)`} stroke={`url(#${id}-edge)`} strokeWidth="9" />
          <rect x="-480" y="-102" width="714" height="542" rx="18" stroke="#98ecff" strokeWidth="4" />
          <path d="M -470 -98 H 217 Q 230 -98 230 -84 V 416 Q 230 436 210 436 H 12" stroke="#7ce4ff" strokeWidth="14" opacity=".65" style={{ filter: 'blur(9px)' }} />
          {Array.from({ length: 10 }, (_, i) => (
            <path key={i} d={`M 196 ${i * 50 - 60} h 18`} stroke="#d6f6ff" strokeWidth="4" />
          ))}
        </g>
      </g>

      {/* 前景的实体纸箱遮住玻璃下半部，交界线随裁切同步移动。 */}
      <image href="/parcel.webp" width="1536" height="1024" clipPath={`url(#${id}-front)`} />
      <g className="sb-scan-slide">
        <g transform={plane}>
          <path d={seam} stroke="#4caaff" strokeWidth="38" opacity=".58" style={{ filter: 'blur(15px)' }} />
          <path d={seam} stroke="#cdf7ff" strokeWidth="5" />
        </g>
      </g>
    </svg>
  );
}
