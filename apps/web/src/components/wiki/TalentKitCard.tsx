/**
 * Talent kit for UGC-creator `person` entities: the looks they come in, what
 * they cost, how they sound and what brands may and may not ask of them.
 *
 * Shown only when the metadata carries a talent profile (see isTalentProfile).
 * The same keys are dropped from the profile card's "More details" so nothing
 * appears twice.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Bot, Check, Copy, ExternalLink, Megaphone, Quote, ShieldCheck, X } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SmartImage } from '@/components/SmartImage';
import { UserText } from '@/components/user-text';
import {
  parseCatchphrases,
  parseHooks,
  parsePalette,
  parseRateCard,
  parseStyles,
  safeImageUrl,
  splitList,
  splitPhrases,
  type StyleVariant,
} from './talentKit';
import { formatPrice } from './roster';

interface Props {
  name: string;
  metadata: Record<string, unknown>;
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">
      {children}
    </h3>
  );
}

function Chips({ items, tone = 'muted' }: { items: string[]; tone?: 'muted' | 'accent' }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((it) => (
        <li
          key={it}
          className={
            tone === 'accent'
              ? 'rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-xs text-primary'
              : 'rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs text-foreground/85'
          }
        >
          <UserText>{it}</UserText>
        </li>
      ))}
    </ul>
  );
}

export function TalentKitCard({ name, metadata: md }: Props) {
  const [openStyle, setOpenStyle] = useState<StyleVariant | null>(null);
  const [copied, setCopied] = useState(false);

  const styles = parseStyles(md);
  const palette = parsePalette(md.palette);
  const rate = parseRateCard(md.rateCardEstimate);
  const hooks = parseHooks(md.sampleHooks);
  const catchphrases = parseCatchphrases(md.catchphrases);
  const platforms = splitList(md.platforms, [',', '·', '|']);
  const formats = splitPhrases(md.contentFormats);
  const categories = splitPhrases(md.brandCategories);
  const handles = splitList(md.handleOptions, [',', '·', '|']);
  const safetyDo = splitList(md.brandSafetyDo, [';', '·', '|']);
  const safetyDont = splitList(md.brandSafetyDont, [';', '·', '|']);
  const niche = text(md.niche);
  const socialBio = text(md.socialBio);
  const disclosure = text(md.aiDisclosure);
  const prompt = text(md.consistencyPrompt);
  const slotMapping = text(md.slotMapping);
  const referenceSheet = safeImageUrl(md.referenceSheetUrl);
  const composite = safeImageUrl(md.stylesCompositeUrl);
  const headshot = safeImageUrl(md.headshotUrl);
  const extraSheets = [
    referenceSheet && { label: 'Reference sheet', url: referenceSheet },
    composite && { label: 'All styles', url: composite },
    headshot && { label: 'Headshot', url: headshot },
  ].filter(Boolean) as { label: string; url: string }[];

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error('Could not copy');
    }
  };

  return (
    <Card id="talent-kit" className="overflow-hidden pt-0">
      <CardHeader className="space-y-3 border-b pt-6 bg-gradient-to-br from-primary/10 via-transparent to-transparent">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Megaphone className="h-4 w-4 text-primary" />
            Talent kit
          </CardTitle>
          {niche && (
            <span className="rounded-full bg-primary px-3 py-0.5 text-xs font-medium text-primary-foreground">
              {niche}
            </span>
          )}
        </div>
        {(platforms.length > 0 || socialBio) && (
          <div className="space-y-2">
            {platforms.length > 0 && <Chips items={platforms} />}
            {socialBio && (
              <p className="text-sm text-muted-foreground">
                <UserText>{socialBio}</UserText>
              </p>
            )}
          </div>
        )}
        {disclosure && (
          <p className="flex items-start gap-2 rounded-md border border-violet-500/30 bg-violet-500/5 px-3 py-2 text-xs text-violet-200/90">
            <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <UserText>{disclosure}</UserText>
          </p>
        )}
      </CardHeader>

      <CardContent className="space-y-8">
        {styles.length > 0 && (
          <section>
            <SectionTitle>Looks · {styles.length} styles</SectionTitle>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {styles.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setOpenStyle(s)}
                  className="group relative aspect-[3/4] overflow-hidden rounded-lg border bg-muted text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label={`${name}, ${s.label} style`}
                >
                  {(s.portrait || s.sheet) && (
                    <SmartImage
                      src={s.portrait ?? s.sheet}
                      resizeStorage
                      sizes="(min-width: 640px) 200px, 50vw"
                      alt={`${name} — ${s.label}`}
                      className="absolute inset-0 h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  )}
                  <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-2.5 pb-2 pt-6 text-xs font-medium text-white">
                    {s.label}
                    {s.sheet && (
                      <span className="block text-[10px] font-normal text-white/70">
                        + character sheet
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
            {extraSheets.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {extraSheets.map((x) => (
                  <a
                    key={x.label}
                    href={x.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {x.label}
                  </a>
                ))}
              </div>
            )}
          </section>
        )}

        {(rate.lines.length > 0 || palette.length > 0) && (
          <div className="grid gap-8 md:grid-cols-[1.4fr_1fr]">
            {rate.lines.length > 0 && (
              <section>
                <SectionTitle>Rate card{rate.note ? ` · ${rate.note}` : ''}</SectionTitle>
                <table className="w-full text-sm">
                  <tbody>
                    {rate.lines.map((l) => (
                      <tr key={l.label} className="border-b border-border/50 last:border-0">
                        <td className="py-2 pr-4 text-foreground/85">
                          <UserText>{l.label}</UserText>
                        </td>
                        <td className="py-2 text-right font-semibold tabular-nums whitespace-nowrap">
                          <UserText>{formatPrice(l.price)}</UserText>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            <div className="space-y-6">
              {palette.length > 0 && (
                <section>
                  <SectionTitle>Palette</SectionTitle>
                  <ul className="grid grid-cols-5 gap-2">
                    {palette.map((c) => (
                      <li key={c.hex + c.name} className="text-center">
                        <span
                          className="block aspect-square w-full rounded-md border border-white/10 shadow-inner"
                          style={{ backgroundColor: c.hex }}
                          title={`${c.name} ${c.hex}`}
                        />
                        <span className="mt-1 block truncate text-[10px] text-muted-foreground">
                          {c.name}
                        </span>
                        <span className="block font-mono text-[10px] text-muted-foreground/70">
                          {c.hex}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {categories.length > 0 && (
                <section>
                  <SectionTitle>Brand categories</SectionTitle>
                  <Chips items={categories} tone="accent" />
                </section>
              )}
            </div>
          </div>
        )}

        {formats.length > 0 && (
          <section>
            <SectionTitle>Content formats</SectionTitle>
            <Chips items={formats} />
          </section>
        )}

        {(hooks.length > 0 || catchphrases.length > 0) && (
          <section>
            <SectionTitle>Hooks & catchphrases</SectionTitle>
            {hooks.length > 0 && (
              <ul className="grid gap-3 sm:grid-cols-3">
                {hooks.map((h) => (
                  <li
                    key={h}
                    className="relative rounded-lg border bg-muted/30 p-3 pl-8 text-sm leading-snug"
                  >
                    <Quote className="absolute left-2.5 top-3 h-3.5 w-3.5 text-primary" />
                    <UserText>{h}</UserText>
                  </li>
                ))}
              </ul>
            )}
            {catchphrases.length > 0 && (
              <p className="mt-3 text-sm italic text-muted-foreground">
                {catchphrases.map((c, i) => (
                  <span key={c}>
                    {i > 0 && <span className="mx-2 not-italic text-primary">·</span>}“
                    <UserText>{c}</UserText>”
                  </span>
                ))}
              </p>
            )}
          </section>
        )}

        {handles.length > 0 && (
          <section>
            <SectionTitle>Handle options</SectionTitle>
            <Chips items={handles} />
          </section>
        )}

        {(safetyDo.length > 0 || safetyDont.length > 0) && (
          <section>
            <SectionTitle>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5" /> Brand safety
              </span>
            </SectionTitle>
            <div className="grid gap-4 sm:grid-cols-2">
              {safetyDo.length > 0 && (
                <ul className="space-y-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3">
                  {safetyDo.map((x) => (
                    <li key={x} className="flex gap-2 text-sm">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      <UserText>{x}</UserText>
                    </li>
                  ))}
                </ul>
              )}
              {safetyDont.length > 0 && (
                <ul className="space-y-2 rounded-lg border border-red-500/25 bg-red-500/5 p-3">
                  {safetyDont.map((x) => (
                    <li key={x} className="flex gap-2 text-sm">
                      <X className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                      <UserText>{x}</UserText>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {prompt && (
          <section>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Consistency prompt
              </h3>
              <Button variant="outline" size="sm" onClick={copyPrompt}>
                {copied ? (
                  <Check className="mr-1.5 h-3.5 w-3.5" />
                ) : (
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                )}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border bg-black/40 p-3 font-mono text-xs leading-relaxed text-foreground/80">
              {prompt}
            </pre>
            {slotMapping && (
              <p className="mt-2 text-xs text-muted-foreground">
                <span className="font-medium">Reference slots:</span>{' '}
                <UserText>{slotMapping}</UserText>
              </p>
            )}
          </section>
        )}
      </CardContent>

      <Dialog open={!!openStyle} onOpenChange={(o) => !o && setOpenStyle(null)}>
        <DialogContent className="max-w-[95vw] sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>
              {name} — {openStyle?.label}
            </DialogTitle>
            <DialogDescription>Portrait and character sheet for this style.</DialogDescription>
          </DialogHeader>
          {openStyle && (
            <div className="grid max-h-[75vh] gap-4 overflow-auto md:grid-cols-[1fr_2fr]">
              {openStyle.portrait && (
                <img
                  src={openStyle.portrait}
                  alt={`${name} — ${openStyle.label} portrait`}
                  className="w-full rounded-lg border object-contain"
                />
              )}
              {openStyle.sheet && (
                <img
                  src={openStyle.sheet}
                  alt={`${name} — ${openStyle.label} character sheet`}
                  className="w-full rounded-lg border object-contain"
                />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
