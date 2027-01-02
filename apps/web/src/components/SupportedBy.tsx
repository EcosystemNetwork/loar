/**
 * Site-wide "Supported by" strip. Logos come from `@/lib/partners` so a
 * new program is one config row plus the asset files. Free.ai is the
 * required grant acknowledgement line, not a logo in the strip.
 */
import { FREE_AI_ACKNOWLEDGEMENT, PARTNERS, type Partner } from '@/lib/partners';
import { cn } from '@/lib/utils';

function PartnerMark({ partner }: { partner: Partner }) {
  const imgClass = 'h-auto w-auto object-contain';
  const imgStyle = {
    maxHeight: partner.markMaxHeight,
    maxWidth: partner.markMaxWidth,
  };
  if (partner.logoDark) {
    return (
      <>
        <img
          src={partner.logo}
          alt={partner.name}
          width={partner.width}
          height={partner.height}
          className={cn(imgClass, 'dark:hidden')}
          style={imgStyle}
        />
        <img
          src={partner.logoDark}
          alt=""
          width={partner.width}
          height={partner.height}
          className={cn(imgClass, 'hidden dark:block')}
          style={imgStyle}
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
      className={imgClass}
      style={imgStyle}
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
      <ul className="grid w-full max-w-3xl grid-cols-2 gap-3 md:grid-cols-3">
        {PARTNERS.map((partner) => (
          <li key={partner.name} className="min-w-0">
            <a
              href={partner.url}
              target="_blank"
              rel="noopener"
              aria-label={partner.name}
              className="flex h-16 w-full items-center justify-center rounded-md px-2 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <PartnerMark partner={partner} />
            </a>
          </li>
        ))}
      </ul>
      <p className="text-center text-lg font-medium text-muted-foreground sm:text-xl">
        {FREE_AI_ACKNOWLEDGEMENT.lead}
        <a
          href={FREE_AI_ACKNOWLEDGEMENT.href}
          target="_blank"
          rel={FREE_AI_ACKNOWLEDGEMENT.rel}
          className="underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground"
        >
          {FREE_AI_ACKNOWLEDGEMENT.name}
        </a>
      </p>
    </section>
  );
}
