// Adapted from shadcn/ui (MIT): variants use the marketing site's shared CSS tokens.
import * as React from "react";
import { type VariantProps } from "class-variance-authority";
import { clsx } from "clsx";
import { buttonVariants } from "./buttonVariants";

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;
export const Button = React.forwardRef<HTMLButtonElement, Props>(
  ({ className, variant, type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={clsx(buttonVariants({ variant }), className)}
      {...props}
    />
  ),
);
Button.displayName = "Button";
