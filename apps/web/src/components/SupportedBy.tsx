/**
 * Site-wide "Supported by" strip. Logos come from `@/lib/partners` so a
 * new program is one config row plus the asset files.
 */
import { PARTNERS, type Partner } from '@/lib/partners';
import { cn } from '@/lib/utils';

function PartnerMark({ partner }: { partner: Partner }) {
  const imgClass = 'h-7 w-auto max-w-[9.5rem] object-contain';
  if (partner.logoDark) {
    return (
      <>
        <img
          src={partner.logo}
          alt={partner.name}
          width={partner.width}
          height={partner.height}
          className={cn(imgClass, 'dark:hidden')}
        />
        <img
          src={partner.logoDark}
          alt=""
          width={partner.width}
          height={partner.height}
          className={cn(imgClass, 'hidden dark:block')}
        />
      </>
    );
  }
  return (
    <img
      src={partner.logo}
      alt={partner.name}
      width={partner.width}
      height={partner.height}
      className={cn(imgClass, partner.caption ? 'h-7 w-7' : undefined)}
    />
  );
}

export function SupportedBy({ className }: { className?: string }) {
  return (
    <section
      aria-labelledby="supported-by-heading"
      className={cn('flex flex-col items-center gap-3', className)}
    >
      <h2
        id="supported-by-heading"
        className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted-foreground/80"
      >
        Supported by
      </h2>
      <ul className="flex flex-wrap items-end justify-center gap-x-8 gap-y-4">
        {PARTNERS.map((partner) => (
          <li key={partner.name}>
            <a
              href={partner.url}
              target="_blank"
              rel="noopener"
              aria-label={partner.caption ?? partner.name}
              className="flex flex-col items-center gap-1.5 rounded-md px-1 py-0.5 text-muted-foreground transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PartnerMark partner={partner} />
              {partner.caption ? (
                <span className="text-xs leading-none text-muted-foreground">
                  {partner.caption}
                </span>
              ) : null}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
