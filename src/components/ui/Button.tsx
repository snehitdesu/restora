import { forwardRef, type ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success" | "accent";
type Size = "sm" | "md" | "lg" | "xl";

const PRESSED = "shadow-[inset_0_-2px_0_0_rgb(36_24_15/0.18)] active:shadow-none";
const VARIANTS: Record<Variant, string> = {
  // Terracotta — the one action colour.
  primary: `bg-action-brand text-white ${PRESSED} hover:bg-action-brand-hover active:bg-action-brand-active disabled:bg-action-brand/40 disabled:shadow-none`,
  // Ivory paper button with an espresso hairline.
  secondary: "bg-paper text-ink-800 border border-ink-300 shadow-xs hover:border-ink-400 hover:bg-paper-warm active:bg-ink-100 disabled:text-ink-400 disabled:shadow-none",
  ghost: "bg-transparent text-ink-700 hover:bg-ink-100 active:bg-ink-200 disabled:text-ink-400",
  danger: `bg-action-danger text-white ${PRESSED} hover:bg-action-danger-hover active:bg-action-danger-hover disabled:bg-action-danger/40 disabled:shadow-none`,
  success: `bg-action-success text-white ${PRESSED} hover:bg-action-success-hover active:bg-action-success-hover disabled:bg-action-success/40 disabled:shadow-none`,
  // Saffron highlight — high-value emphasis (with ink text).
  accent: `bg-vanilla-300 text-ink-900 ${PRESSED} hover:bg-vanilla-400 active:bg-vanilla-400 dark:hover:bg-vanilla-200 dark:active:bg-vanilla-200 disabled:bg-vanilla-200/60 disabled:text-ink-400 disabled:shadow-none`,
};
const SIZES: Record<Size, string> = {
  // On touch screens small and medium buttons reach the 44 px touch minimum (`coarse:` in tailwind.config.ts).
  sm: "h-8 px-2.5 text-sm coarse:h-11 coarse:px-3.5",
  md: "h-[2.375rem] px-3.5 text-sm coarse:h-11",
  lg: "h-11 px-4 text-[0.95rem]",
  xl: "h-14 px-5 text-base", // touch targets on POS action bar
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "secondary", size = "md", loading = false, disabled, className = "", children, type = "button", ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex select-none items-center justify-center gap-2 rounded-md font-semibold tracking-[-0.005em] outline-none transition-[background-color,border-color,box-shadow,transform] duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 active:translate-y-px disabled:cursor-not-allowed disabled:active:translate-y-0 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      {...rest}
    >
      {loading && <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  );
});
