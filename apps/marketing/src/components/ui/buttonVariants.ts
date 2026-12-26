// Adapted from shadcn/ui (MIT): variants use the marketing site's shared CSS tokens.
import { cva } from "class-variance-authority";

export const buttonVariants = cva("ui-button", {
  variants: {
    variant: {
      default: "",
      outline: "ui-button-outline",
      ghost: "ui-button-ghost",
    },
  },
  defaultVariants: { variant: "default" },
});
