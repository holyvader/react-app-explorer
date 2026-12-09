import type { ButtonHTMLAttributes } from "react";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: string;
  tone?: "neutral" | "danger";
}

/** Its own props (icon, tone) and a button's, from React's DOM types. */
export const IconButton = ({ icon, tone = "neutral", ...rest }: IconButtonProps) => (
  <button data-tone={tone} {...rest}>
    {icon}
  </button>
);
