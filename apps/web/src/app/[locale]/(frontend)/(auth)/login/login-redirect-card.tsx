import { Loader2 } from "lucide-react";

type LoginRedirectCardProps = {
  title: string;
  description: string;
  status: string;
};

export function LoginRedirectCard({ title, description, status }: LoginRedirectCardProps) {
  return (
    <div className="mx-auto w-full max-w-sm text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/20">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
      </div>

      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>

      <div className="mt-6 rounded-xl border bg-card/90 p-5 shadow-xl shadow-primary/5">
        <div
          role="progressbar"
          aria-label={status}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded-full bg-primary/15"
        >
          <div className="h-full w-1/2 animate-pulse rounded-full bg-primary" />
        </div>
        <p className="mt-4 text-sm font-medium">{status}</p>
      </div>
    </div>
  );
}
