import { cn } from "../cn";

export const containerSizeClassNames = {
  default: "max-w-7xl",
  wide: "max-w-[100rem] 2xl:max-w-[112rem]",
} as const;

interface ContainerProps {
  children: React.ReactNode;
  className?: string;
  size?: keyof typeof containerSizeClassNames;
}

export function Container({ children, className, size = "default" }: ContainerProps) {
  return (
    <div data-slot="container" className={cn(
      "mx-auto w-full px-4 sm:px-6 lg:px-8",
      containerSizeClassNames[size],
      className,
    )}>
      {children}
    </div>
  );
}
