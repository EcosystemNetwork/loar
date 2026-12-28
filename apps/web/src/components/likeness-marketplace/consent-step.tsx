/** Consent attestation step for registering a likeness. */

import { ShieldCheck } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import {
  LIKENESS_MODALITIES,
  LIKENESS_USE_CASES,
  LIKENESS_USE_CASE_LABELS,
  LIKENESS_PROHIBITIONS,
  LIKENESS_PROHIBITION_LABELS,
  LIKENESS_ATTESTATION_TEXT_V1,
  type LikenessModality,
  type LikenessUseCase,
  type LikenessProhibition,
} from '@/hooks/useEntities';

export interface ConsentState {
  modalities: Set<LikenessModality>;
  allowedUseCases: Set<LikenessUseCase>;
  prohibitions: Set<LikenessProhibition>;
  permitSale: boolean;
  permitLease: boolean;
  permitLicense: boolean;
  realPerson: boolean;
  attestationChecked: boolean;
}

export function emptyConsentState(opts?: {
  defaultModalities?: LikenessModality[];
  defaultUseCases?: LikenessUseCase[];
}): ConsentState {
  return {
    modalities: new Set(opts?.defaultModalities ?? ['full']),
    allowedUseCases: new Set(
      opts?.defaultUseCases ?? ['narrative_film', 'audiobook', 'gaming', 'documentary']
    ),
    prohibitions: new Set([...LIKENESS_PROHIBITIONS]),
    permitSale: false,
    permitLease: true,
    permitLicense: true,
    realPerson: true,
    attestationChecked: false,
  };
}

export function consentStateReady(state: ConsentState, opts?: { requireModalities?: boolean }) {
  if (opts?.requireModalities && state.modalities.size === 0) return false;
  return (
    state.allowedUseCases.size > 0 &&
    (state.permitSale || state.permitLease || state.permitLicense) &&
    state.attestationChecked
  );
}

interface ConsentStepProps {
  state: ConsentState;
  onChange: (next: ConsentState) => void;
  /** Show the modality selector. Voice listings pin to ['full']; likeness lets users pick. */
  showModalities?: boolean;
}

function toggleInSet<T>(set: Set<T>, val: T): Set<T> {
  const next = new Set(set);
  if (next.has(val)) next.delete(val);
  else next.add(val);
  return next;
}

export function ConsentStep({ state, onChange, showModalities = false }: ConsentStepProps) {
  return (
    <div className="p-5 space-y-6">
      <div className="flex items-start gap-3 p-4 bg-primary/5 rounded-lg border border-primary/20">
        <ShieldCheck className="size-5 text-primary shrink-0 mt-0.5" />
        <div className="text-sm">
          <p className="font-semibold mb-1">Consent attestation</p>
          <p className="text-muted-foreground text-xs">
            Confirm rights to commercialize this likeness and choose the specific terms buyers can
            purchase under. Phase 1 uses a click-through attestation; KYC + liveness verification
            will follow in a later release.
          </p>
        </div>
      </div>

      {/* Real person */}
      <div className="space-y-2">
        <Label className="text-sm font-semibold">Subject</Label>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={state.realPerson ? 'default' : 'outline'}
            onClick={() => onChange({ ...state, realPerson: true })}
          >
            My own likeness
          </Button>
          <Button
            size="sm"
            variant={!state.realPerson ? 'default' : 'outline'}
            onClick={() => onChange({ ...state, realPerson: false })}
          >
            AI persona / character
          </Button>
        </div>
      </div>

      {/* Modalities (likeness only) */}
      {showModalities && (
        <>
          <Separator />
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Modalities you are licensing</Label>
            <p className="text-xs text-muted-foreground">
              Each modality must be backed by at least one reference asset you uploaded.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {LIKENESS_MODALITIES.map((m) => {
                const on = state.modalities.has(m);
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() =>
                      onChange({ ...state, modalities: toggleInSet(state.modalities, m) })
                    }
                    className={`px-2.5 py-1 rounded-full text-xs border capitalize ${
                      on
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background border-border hover:bg-muted'
                    }`}
                  >
                    {m}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      <Separator />

      {/* Deal types */}
      <div className="space-y-2">
        <Label className="text-sm font-semibold">Deal types you'll allow</Label>
        <div className="space-y-2">
          <DealTypeCheckbox
            checked={state.permitSale}
            onChange={(v) => onChange({ ...state, permitSale: v })}
            label="Sale"
            sub="Permanent transfer of usage rights. Buyer pays once and keeps perpetual access."
          />
          <DealTypeCheckbox
            checked={state.permitLease}
            onChange={(v) => onChange({ ...state, permitLease: v })}
            label="Lease"
            sub="Time-bounded rental. Buyer pays per day; access auto-expires."
          />
          <DealTypeCheckbox
            checked={state.permitLicense}
            onChange={(v) => onChange({ ...state, permitLicense: v })}
            label="License"
            sub="Usage rights for a fixed term with ongoing royalty on revenue."
          />
        </div>
      </div>

      <Separator />

      {/* Use cases */}
      <div className="space-y-2">
        <Label className="text-sm font-semibold">Authorized use cases</Label>
        <p className="text-xs text-muted-foreground">
          Buyers can only use this likeness in projects matching one of these categories.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {LIKENESS_USE_CASES.map((uc) => {
            const on = state.allowedUseCases.has(uc);
            return (
              <button
                key={uc}
                type="button"
                onClick={() =>
                  onChange({ ...state, allowedUseCases: toggleInSet(state.allowedUseCases, uc) })
                }
                className={`px-2.5 py-1 rounded-full text-xs border ${
                  on
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-background border-border hover:bg-muted'
                }`}
              >
                {LIKENESS_USE_CASE_LABELS[uc]}
              </button>
            );
          })}
        </div>
      </div>

      <Separator />

      {/* Prohibitions */}
      <div className="space-y-2">
        <Label className="text-sm font-semibold">Hard prohibitions</Label>
        <p className="text-xs text-muted-foreground">
          These uses are never authorized — buyers cannot opt out of them.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {LIKENESS_PROHIBITIONS.map((p) => {
            const on = state.prohibitions.has(p);
            return (
              <button
                key={p}
                type="button"
                onClick={() =>
                  onChange({ ...state, prohibitions: toggleInSet(state.prohibitions, p) })
                }
                className={`px-2.5 py-1 rounded-full text-xs border ${
                  on
                    ? 'bg-destructive/10 text-destructive border-destructive/30'
                    : 'bg-background border-border'
                }`}
              >
                {on ? '✓ ' : ''}
                {LIKENESS_PROHIBITION_LABELS[p]}
              </button>
            );
          })}
        </div>
      </div>

      <Separator />

      {/* Attestation */}
      <div className="space-y-2">
        <Label className="text-sm font-semibold">Attestation</Label>
        <div className="text-xs text-muted-foreground p-3 bg-muted rounded-lg max-h-32 overflow-y-auto leading-relaxed">
          {LIKENESS_ATTESTATION_TEXT_V1}
        </div>
        <label className="flex items-start gap-2 cursor-pointer">
          <Checkbox
            checked={state.attestationChecked}
            onCheckedChange={(c) => onChange({ ...state, attestationChecked: c === true })}
          />
          <span className="text-sm">
            I have read and agree to the above attestation. I am signing as the rights holder of
            this likeness.
          </span>
        </label>
      </div>
    </div>
  );
}

function DealTypeCheckbox({
  checked,
  onChange,
  label,
  sub,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  sub: string;
}) {
  return (
    <label className="flex items-start gap-2 cursor-pointer">
      <Checkbox checked={checked} onCheckedChange={(c) => onChange(c === true)} />
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
    </label>
  );
}

// ── Pricing step ─────────────────────────────────────────────────────────
