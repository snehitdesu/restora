/**
 * The sign-in illustration: RESTORA's own artwork in the brand palette (terracotta, saffron, espresso, ivory). A
 * billing tablet with an order, the kitchen ticket it sent ("3(X) … 3(X)", as RESTORA prints it) and a cup of chai:
 * the counter, the kitchen and the guest in one picture. Pure SVG: crisp at any size, no image request, decorative
 * (the heading beside it carries the meaning, so screen readers skip it).
 */
export function AuthIllustration({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 520 380" className={className} aria-hidden focusable="false" role="presentation">
      {/* soft floor shape */}
      <ellipse cx="262" cy="318" rx="232" ry="44" fill="#f6dccd" />
      <ellipse cx="262" cy="318" rx="160" ry="26" fill="#ecbaa1" opacity="0.45" />

      {/* billing tablet */}
      <g transform="translate(70 70)">
        <rect x="0" y="0" width="260" height="196" rx="18" fill="#24180f" />
        <rect x="10" y="10" width="240" height="176" rx="10" fill="#fffcf6" />
        <rect x="10" y="10" width="240" height="30" rx="10" fill="#c85a35" />
        <rect x="10" y="30" width="240" height="10" fill="#c85a35" />
        <circle cx="30" cy="25" r="6" fill="#fffcf6" opacity="0.9" />
        <rect x="44" y="21" width="62" height="8" rx="4" fill="#fffcf6" opacity="0.9" />
        <rect x="196" y="19" width="42" height="12" rx="6" fill="#efca6e" />
        {/* order lines */}
        {[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(26 ${58 + i * 30})`}>
            <rect width="20" height="20" rx="6" fill={["#f6dfa3", "#d5e3c8", "#f6dccd"][i]} />
            <rect x="30" y="3" width={[96, 78, 110][i]} height="7" rx="3.5" fill="#4a3a2c" opacity="0.85" />
            <rect x="30" y="13" width={[52, 64, 40][i]} height="5" rx="2.5" fill="#76634f" opacity="0.45" />
            <rect x="170" y="5" width="38" height="8" rx="4" fill="#4a3a2c" opacity="0.7" />
          </g>
        ))}
        <rect x="26" y="150" width="182" height="1.5" fill="#e6dac6" />
        <rect x="26" y="158" width="60" height="9" rx="4.5" fill="#24180f" opacity="0.8" />
        <rect x="150" y="155" width="84" height="22" rx="8" fill="#b04a29" />
        <rect x="166" y="163" width="52" height="6" rx="3" fill="#fffcf6" />
        {/* stand */}
        <path d="M104 196 L156 196 L170 236 L90 236 Z" fill="#3b2a1d" />
        <rect x="70" y="232" width="120" height="10" rx="5" fill="#24180f" />
      </g>

      {/* kitchen ticket, tilted, with its zig-zag tear */}
      <g transform="translate(330 46) rotate(7)">
        <path d="M0 0 H128 V188 l-8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 -8 -8 -8 8 Z" fill="#ffffff" stroke="#e6dac6" strokeWidth="1.5" />
        <rect x="30" y="16" width="68" height="12" rx="3" fill="#24180f" />
        <rect x="40" y="34" width="48" height="7" rx="3" fill="#76634f" opacity="0.6" />
        <rect x="12" y="52" width="104" height="2" fill="#24180f" opacity="0.7" />
        {[0, 1, 2].map((i) => (
          <g key={i} transform={`translate(12 ${66 + i * 34})`}>
            <text x="0" y="11" fontFamily="ui-monospace, Menlo, Consolas, monospace" fontSize="11" fontWeight="700" fill="#24180f">{["3(X)", "1(X)", "2(X)"][i]}</text>
            <rect x="32" y="3" width={[40, 34, 44][i]} height="8" rx="3" fill="#4a3a2c" opacity="0.75" />
            <text x="76" y="11" fontFamily="ui-monospace, Menlo, Consolas, monospace" fontSize="11" fontWeight="700" fill="#c85a35">{["3(X)", "1(X)", "2(X)"][i]}</text>
            <rect x="32" y="16" width={[30, 46, 24][i]} height="6" rx="3" fill="#4a3a2c" opacity="0.4" />
          </g>
        ))}
        <rect x="12" y="170" width="104" height="2" fill="#24180f" opacity="0.7" />
      </g>

      {/* cup of chai with steam */}
      <g transform="translate(372 236)">
        <path d="M6 6 Q14 -6 6 -18 Q-2 -30 6 -42" fill="none" stroke="#d4c4ac" strokeWidth="4" strokeLinecap="round" />
        <path d="M26 6 Q34 -6 26 -18 Q18 -30 26 -42" fill="none" stroke="#d4c4ac" strokeWidth="4" strokeLinecap="round" />
        <path d="M-12 12 H48 L42 64 Q40 76 28 76 H8 Q-4 76 -6 64 Z" fill="#e4b048" />
        <path d="M48 24 Q68 24 66 40 Q64 56 44 54" fill="none" stroke="#e4b048" strokeWidth="7" />
        <rect x="-14" y="8" width="64" height="9" rx="4.5" fill="#cf942b" />
        <ellipse cx="18" cy="80" rx="40" ry="7" fill="#24180f" opacity="0.12" />
      </g>

      {/* sparkles */}
      <path d="M44 120 l4 -10 4 10 10 4 -10 4 -4 10 -4 -10 -10 -4 Z" fill="#efca6e" />
      <path d="M470 270 l3 -7 3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 Z" fill="#c85a35" opacity="0.7" />
      <circle cx="60" cy="250" r="5" fill="#c85a35" opacity="0.35" />
    </svg>
  );
}
