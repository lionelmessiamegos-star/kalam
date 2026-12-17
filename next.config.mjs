/**
 * هيدرز أمان لكل الردود (م13).
 *
 * CSP: التطبيق ما بيحمّلش أي حاجة من بره (خطوط محلية، API نفس المصدر،
 * سيرفس وركر محلي)، فالسياسة مقفولة على 'self'. الاستثناء الوحيد
 * 'unsafe-inline' للسكريبتات والستايلات: Next بيحقن سكريبتات hydration
 * وستايلات inline، وعندنا سكريبت مظهر صغير قبل أول رسم. من غير nonce
 * (محتاج middleware وبيكسر التخزين الثابت) ده أقصى قفل عملي دلوقتي،
 * ولسه بيمنع أي مصدر خارجي وobject وframing.
 * التطوير بيحتاج 'unsafe-eval' وwebsocket للـHMR، فبيتضافوا في dev بس.
 * HSTS في الإنتاج بس، عشان التطوير المحلي http ما يتقفلش.
 */
const isProduction = process.env.NODE_ENV === "production";

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProduction ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${isProduction ? "" : " ws: wss:"}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  ...(isProduction
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]
    : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
