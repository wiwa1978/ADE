"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { getPathSegments } from "@/lib/utils";

function formatSegment(segment: string) {
  return segment
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

// Mount points that exist only to host generically-rendered routes; they carry no
// page of their own, so they must not appear as a clickable crumb.
const routeMountSegments = new Set(["extensions"]);

export default function BreadcrumbPageClient() {
  const path = usePathname();
  const t = useTranslations('breadcrumb');

  const pathSegments = getPathSegments(path);
  const segments = pathSegments
    .map((segment, index) => ({ segment, href: `/${pathSegments.slice(0, index + 1).join("/")}` }))
    .filter((entry) => !routeMountSegments.has(entry.segment));

  // If no segments, default to dashboard
  if (segments.length === 0) {
    return (
      <BreadcrumbItem>
        <BreadcrumbPage className="text-foreground text-sm font-medium">
          {t('dashboard')}
        </BreadcrumbPage>
      </BreadcrumbItem>
    );
  }

  return (
    <>
      {segments.map(({ segment, href }, index) => {
        const isLast = index === segments.length - 1;
        
        // Check if segment is a UUID (skip translation for UUIDs)
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment);
        
        const translated = isUUID ? 'user' : t.has(segment) ? t(segment) : formatSegment(segment);
        const capitalized = translated.charAt(0).toUpperCase() + translated.slice(1);
        
        // Path for this segment, including any hidden mount segments above it
        const segmentPath = href;

        if (isLast) {
          // Last segment - render as page (not clickable)
          return (
            <BreadcrumbItem key={segment}>
              <BreadcrumbPage className="text-foreground text-sm font-medium">
                {capitalized}
              </BreadcrumbPage>
            </BreadcrumbItem>
          );
        } else {
          // Not last segment - render as link
          return (
            <div key={segment} className="flex items-center">
              <BreadcrumbItem>
                <BreadcrumbLink 
                  href={segmentPath}
                  className="text-muted-foreground hover:text-foreground text-sm font-medium"
                >
                  {capitalized}
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="text-muted-foreground" />
            </div>
          );
        }
      })}
    </>
  );
}
