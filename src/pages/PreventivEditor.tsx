import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import ConfirmDialog from "@/components/ConfirmDialog";
import ToothChart from "@/components/ToothChart";
import {
  ArrowLeft, Plus, Trash2, Download, Save, FileText, GripVertical, Sparkles, Languages, Percent,
  CalendarIcon, X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ChecklistItem, generatePreventivPdf, QuoteItem } from "@/lib/generatePreventivPdf";
import { generatePreventivPdfV2 } from "@/lib/generatePreventivPdfV2";
import { PreventivLang, PreventivReserveOverrides, PREVENTIV_STRINGS } from "@/lib/preventivTranslations";
import { fmtDate } from "@/lib/dateFormat";

const LANGUAGE_OPTIONS: { value: PreventivLang; label: string; flag: string }[] = [
  { value: "en", label: "English", flag: "🇬🇧" },
  { value: "it", label: "Italiano", flag: "🇮🇹" },
  { value: "fr", label: "Français", flag: "🇫🇷" },
];

const CURRENCY_OPTIONS: { value: string; label: string; symbol: string }[] = [
  { value: "EUR", label: "Euro", symbol: "€" },
  { value: "GBP", label: "Paund", symbol: "£" },
];

const CURRENCY_SYMBOLS: Record<string, string> = { EUR: "€", GBP: "£" };

interface Row extends QuoteItem {
  _key: string;
}

const SECTION_PRESETS = ["Upper Jaw", "Lower Jaw", "Preventiv", "Shtesa"];

const DEFAULT_CONTACT_LINE = "Contact: +355696062711";
const DEFAULT_EMAIL_LINE = "Email: clinicauravita@gmail.com";
const DEFAULT_WEBSITE_LINE = "Website: www.auravitaclinic.al";

let keySeq = 0;
const newKey = () => `r${Date.now()}_${keySeq++}`;

function emptyRow(section: string): Row {
  return {
    _key: newKey(), section, service: "", qty: "1", unit_price: "", total: "",
    discountEnabled: false, discountType: "percent", discountValue: "",
  };
}

function defaultRows(): Row[] {
  return [emptyRow("Upper Jaw"), emptyRow("Lower Jaw")];
}

function defaultServicesChecklist(): ChecklistItem[] {
  return PREVENTIV_STRINGS.en.servicesLines.map((text) => ({ text, checked: true }));
}

function calcTotal(qty: string, unitPrice: string): string {
  const q = Number(String(qty).replace(",", ".")) || 0;
  const p = Number(String(unitPrice).replace(/[^0-9.,-]/g, "").replace(",", ".")) || 0;
  const t = q * p;
  return t ? String(Number(t.toFixed(2))) : "";
}

export default function PreventivEditor() {
  // Two route shapes feed this component:
  //  /leads/:id/preventiv        -> id = lead id, quoteId undefined (new)
  //  /leads/:id/preventiv/:quoteId -> editing an existing saved quote
  const { id: leadId, quoteId } = useParams();
  const nav = useNavigate();
  const { companyId, user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [lead, setLead] = useState<any>(null);
  const [company, setCompany] = useState<any>(null);
  const [reserveOverrides, setReserveOverrides] = useState<Partial<Record<PreventivLang, PreventivReserveOverrides>>>({});
  const [depositSettings, setDepositSettings] = useState<{ depositAmount?: number; depositDeduct?: number }>({});
  const [operatorFirstName, setOperatorFirstName] = useState("");
  const [operatorLastName, setOperatorLastName] = useState("");
  const [title, setTitle] = useState("Preventiv");
  const [notes, setNotes] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [rows, setRows] = useState<Row[]>([]);
  const [validUntil, setValidUntil] = useState("");
  const [contactLine, setContactLine] = useState(DEFAULT_CONTACT_LINE);
  const [emailLine, setEmailLine] = useState(DEFAULT_EMAIL_LINE);
  const [websiteLine, setWebsiteLine] = useState(DEFAULT_WEBSITE_LINE);
  const [servicesChecklist, setServicesChecklist] = useState<ChecklistItem[]>(defaultServicesChecklist());
  const [selectedTeeth, setSelectedTeeth] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [pastQuotes, setPastQuotes] = useState<any[]>([]);
  const [deleteQuoteId, setDeleteQuoteId] = useState<string | null>(null);
  const [langDialogOpen, setLangDialogOpen] = useState(false);
  const [langDialogVariant, setLangDialogVariant] = useState<"live" | "test">("live");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const { data: l } = await supabase.from("leads").select("*").eq("id", leadId).maybeSingle();
      if (cancelled || !l) { setLoading(false); return; }
      const { data: c } = await supabase.from("companies").select("*").eq("id", l.company_id).maybeSingle();
      if (cancelled) return;
      setLead(l);
      setCompany(c);

      if (l.company_id) {
        const { data: rt } = await supabase.from("company_preventiv_texts").select("overrides").eq("company_id", l.company_id).maybeSingle();
        if (!cancelled) {
          const raw = (rt?.overrides as any) ?? {};
          const { depositAmount, depositDeduct, ...langOverrides } = raw;
          setReserveOverrides(langOverrides);
          setDepositSettings({ depositAmount, depositDeduct });
        }
      }

      const { data: quotes } = await supabase.from("quotes").select("*").eq("lead_id", leadId).order("created_at", { ascending: false });
      if (cancelled) return;
      setPastQuotes(quotes ?? []);

      if (quoteId) {
        const existing = (quotes ?? []).find((q: any) => q.id === quoteId);
        if (existing) {
          setTitle(existing.title);
          setNotes(existing.notes ?? "");
          setCurrency(existing.currency ?? "EUR");
          setRows((existing.items as unknown as QuoteItem[]).map((it) => ({ ...it, _key: newKey() })));
          setValidUntil(existing.valid_until ?? "");
          setContactLine(existing.contact_line ?? DEFAULT_CONTACT_LINE);
          setEmailLine(existing.email_line ?? DEFAULT_EMAIL_LINE);
          setWebsiteLine(existing.website_line ?? DEFAULT_WEBSITE_LINE);
          setServicesChecklist(
            (existing.services_checklist as ChecklistItem[] | null) ?? defaultServicesChecklist()
          );
          setSelectedTeeth((existing.selected_teeth as number[] | null) ?? []);
        }
      } else {
        setRows(defaultRows());
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [leadId, quoteId]);

  const rowDiscountedTotal = (r: Row) => {
    const base = Number(String(r.total).replace(/[^0-9.-]/g, "")) || 0;
    if (!r.discountEnabled || !r.discountValue) return base;
    const dv = Number(String(r.discountValue).replace(",", ".")) || 0;
    const discounted = Math.max(0, r.discountType === "fixed" ? base - dv : base - (base * dv) / 100);
    return Number(discounted.toFixed(2));
  };

  const grandTotal = useMemo(() => {
    return rows.reduce((sum, r) => sum + rowDiscountedTotal(r), 0);
  }, [rows]);

  const updateRow = (key: string, patch: Partial<Row>) => {
    setRows((prev) => prev.map((r) => {
      if (r._key !== key) return r;
      const next = { ...r, ...patch };
      if (patch.qty !== undefined || patch.unit_price !== undefined) {
        next.total = calcTotal(next.qty, next.unit_price);
      }
      return next;
    }));
  };

  const addRow = (section?: string) => {
    setRows((prev) => [...prev, emptyRow(section ?? prev[prev.length - 1]?.section ?? "Preventiv")]);
  };

  /** Insert a new empty row directly after the given row, in the same section. */
  const insertRowAfter = (key: string) => {
    setRows((prev) => {
      const idx = prev.findIndex((r) => r._key === key);
      if (idx === -1) return prev;
      const next = [...prev];
      next.splice(idx + 1, 0, emptyRow(prev[idx].section));
      return next;
    });
  };

  const removeRow = (key: string) => setRows((prev) => prev.filter((r) => r._key !== key));

  const updateChecklistItem = (idx: number, patch: Partial<ChecklistItem>) => {
    setServicesChecklist((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const addChecklistItem = () => {
    setServicesChecklist((prev) => [...prev, { text: "", checked: true }]);
  };

  const removeChecklistItem = (idx: number) => {
    setServicesChecklist((prev) => prev.filter((_, i) => i !== idx));
  };

  const toothSectionName = (tooth: number) => `Dhëmbi ${tooth}`;

  /** Clicking a tooth both highlights it on the chart and scaffolds a section in the items
   *  table below (one empty row) so issues + prices can be added for that tooth. Unclicking
   *  it removes that section again — but only while it's still empty, so filled-in data is
   *  never silently discarded. */
  const toggleTooth = (tooth: number) => {
    const isSelected = selectedTeeth.includes(tooth);
    const sectionName = toothSectionName(tooth);
    if (isSelected) {
      setSelectedTeeth((prev) => prev.filter((t) => t !== tooth));
      setRows((prev) => {
        const sectionRows = prev.filter((r) => r.section === sectionName);
        const hasData = sectionRows.some((r) => r.service.trim() || r.unit_price.trim());
        return hasData ? prev : prev.filter((r) => r.section !== sectionName);
      });
    } else {
      setSelectedTeeth((prev) => [...prev, tooth]);
      setRows((prev) => (prev.some((r) => r.section === sectionName) ? prev : [...prev, emptyRow(sectionName)]));
    }
  };

  const fmtDDMMYYYY = (d: Date) => {
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    return `${dd}/${mm}/${d.getFullYear()}`;
  };

  const toISODate = (d: Date) => {
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  };

  const validUntilDate = validUntil ? new Date(`${validUntil}T00:00:00`) : undefined;

  const fmtDate = (iso: string) => {
    if (!iso) return null;
    const d = new Date(`${iso}T00:00:00`);
    if (isNaN(d.getTime())) return null;
    return fmtDDMMYYYY(d);
  };

  const buildPdfData = (language: PreventivLang) => ({
    clinicName: company?.name ?? "Klinika",
    clinicPhone: company?.phone,
    clinicEmail: company?.email,
    clinicWebsite: company?.website,
    clinicAddress: company?.address,
    patientName: `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`.trim(),
    date: fmtDDMMYYYY(new Date()),
    validUntil: fmtDate(validUntil),
    items: rows.filter((r) => r.service.trim()).map(({ _key, ...rest }) => rest),
    currency,
    notes,
    language,
    contactLine,
    emailLine,
    websiteLine,
    servicesChecklist,
    selectedTeeth,
    reserveOverrides,
  });

  const openLanguagePicker = (variant: "live" | "test" = "live") => {
    if (rows.every((r) => !r.service.trim())) { toast.error("Shto të paktën një shërbim"); return; }
    setLangDialogVariant(variant);
    setLangDialogOpen(true);
  };

  /** Persists the quote. Returns the error (if any) without toasting, so callers can decide how to react. */
  const persistQuote = async (): Promise<{ error: string | null }> => {
    if (!companyId || !leadId) return { error: "Mungon pacienti ose kompania" };
    const items = rows.filter((r) => r.service.trim()).map(({ _key, ...rest }) => rest);
    const payload = {
      lead_id: leadId, company_id: companyId, created_by: user?.id,
      title: title.trim() || "Preventiv", items, currency, total: grandTotal, notes: notes || null,
      valid_until: validUntil || null,
      contact_line: contactLine || DEFAULT_CONTACT_LINE,
      email_line: emailLine || DEFAULT_EMAIL_LINE,
      website_line: websiteLine || DEFAULT_WEBSITE_LINE,
      services_checklist: servicesChecklist,
      selected_teeth: selectedTeeth,
    };
    let error;
    if (quoteId) {
      ({ error } = await supabase.from("quotes").update(payload).eq("id", quoteId));
    } else {
      const { data, error: insErr } = await supabase.from("quotes").insert(payload).select("id").single();
      error = insErr;
      if (!error && data) {
        nav(`/leads/${leadId}/preventiv/${data.id}`, { replace: true });
      }
    }
    if (!error) {
      const { data: quotes } = await supabase.from("quotes").select("*").eq("lead_id", leadId).order("created_at", { ascending: false });
      setPastQuotes(quotes ?? []);
    }
    return { error: error?.message ?? null };
  };

  const downloadPdf = async (language: PreventivLang) => {
    setLangDialogOpen(false);
    setGenerating(true);
    try {
      const { error } = await persistQuote();
      if (error) { toast.error(error); return; }
      const isTest = langDialogVariant === "test";
      const bytes = isTest
        ? await generatePreventivPdfV2({
            clinicName: company?.name ?? "AuraVita Clinic",
            clinicPhone: company?.phone,
            patientName: `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`.trim(),
            operatorName: `${operatorFirstName} ${operatorLastName}`.trim(),
            date: fmtDDMMYYYY(new Date()),
            validUntil: fmtDate(validUntil),
            items: rows.filter((r) => r.service.trim()).map(({ _key, ...rest }) => rest),
            currency,
            language,
            reserveOverrides,
            depositAmount: depositSettings.depositAmount,
            depositDeduct: depositSettings.depositDeduct,
          })
        : await generatePreventivPdf(buildPdfData(language));
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Preventiv${isTest ? "_Test" : ""}_${(lead?.first_name ?? "pacient")}_${(lead?.last_name ?? "")}_${language}.pdf`.replace(/\s+/g, "_");
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error("Gabim gjatë krijimit të PDF: " + (err?.message ?? ""));
    } finally {
      setGenerating(false);
    }
  };

  const saveQuote = async () => {
    if (rows.every((r) => !r.service.trim())) { toast.error("Shto të paktën një shërbim"); return; }
    setSaving(true);
    const { error } = await persistQuote();
    setSaving(false);
    if (error) { toast.error(error); return; }
    toast.success("Preventivi u ruajt");
  };

  const loadQuote = (q: any) => {
    nav(`/leads/${leadId}/preventiv/${q.id}`);
  };

  const deleteQuote = async () => {
    if (!deleteQuoteId) return;
    const { error } = await supabase.from("quotes").delete().eq("id", deleteQuoteId);
    setDeleteQuoteId(null);
    if (error) { toast.error(error.message); return; }
    toast.success("Preventivi u fshi");
    setPastQuotes((prev) => prev.filter((q) => q.id !== deleteQuoteId));
    if (quoteId === deleteQuoteId) nav(`/leads/${leadId}/preventiv`, { replace: true });
  };

  if (loading) return (
    <div className="space-y-4 max-w-5xl">
      <Skeleton className="h-7 w-40 rounded" />
      <Skeleton className="h-40 rounded-xl" />
      <Skeleton className="h-80 rounded-xl" />
    </div>
  );
  if (!lead) return <div className="p-12 text-center text-muted-foreground text-sm">Pacienti nuk u gjet.</div>;

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button
          onClick={() => nav(`/leads/${leadId}`)}
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Kthehu te pacienti
        </button>
      </div>

      <div className="bg-card rounded-xl border border-border p-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-[hsl(38,62%,52%)]/15 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5 text-[hsl(38,62%,52%)]" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Krijo Preventiv</h1>
            <p className="text-sm text-muted-foreground">
              Për <span className="font-semibold text-foreground">{lead.first_name} {lead.last_name}</span>
            </p>
          </div>
        </div>
      </div>

      {/* Past quotes for this lead */}
      {pastQuotes.length > 0 && (
        <div className="bg-card rounded-xl border border-border p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">Preventivat e mëparshëm</p>
          <div className="flex flex-wrap gap-2">
            {pastQuotes.map((q) => (
              <button
                key={q.id}
                onClick={() => loadQuote(q)}
                className={cn(
                  "flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors",
                  q.id === quoteId ? "border-[hsl(38,62%,52%)] bg-[hsl(38,62%,52%)]/10" : "border-border hover:bg-muted"
                )}
              >
                <FileText className="w-3.5 h-3.5" />
                {q.title} · {CURRENCY_SYMBOLS[q.currency ?? "EUR"] ?? q.currency}{Number(q.total).toLocaleString()}
                <span className="text-muted-foreground">{fmtDate(q.created_at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="bg-card rounded-xl border border-border p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Titulli</Label>
            <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Monedha</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger className="mt-1 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCY_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.symbol} {opt.label} ({opt.value})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Vlefshëm deri më (opsionale)</Label>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className={cn(
                    "mt-1 w-full justify-start text-left font-normal h-9",
                    !validUntilDate && "text-muted-foreground"
                  )}
                >
                  <CalendarIcon className="mr-2 h-4 w-4 shrink-0" />
                  {validUntilDate ? fmtDDMMYYYY(validUntilDate) : <span>dd/mm/yyyy</span>}
                  {validUntilDate && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => { e.stopPropagation(); setValidUntil(""); }}
                      className="ml-auto rounded-sm p-0.5 hover:bg-muted text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={validUntilDate}
                  onSelect={(d) => setValidUntil(d ? toISODate(d) : "")}
                  initialFocus
                />
              </PopoverContent>
            </Popover>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Emri i operatorit (Test PDF)</Label>
            <Input className="mt-1" value={operatorFirstName} onChange={(e) => setOperatorFirstName(e.target.value)} placeholder="Emri" />
          </div>
          <div>
            <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Mbiemri i operatorit (Test PDF)</Label>
            <Input className="mt-1" value={operatorLastName} onChange={(e) => setOperatorLastName(e.target.value)} placeholder="Mbiemri" />
          </div>
        </div>

        <div>
          <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dhëmbët e trajtuar — kliko një dhëmb për t'i shtuar çështje (shfaqet në PDF)</Label>
          <div className="mt-1">
            <ToothChart selected={selectedTeeth} onToggle={toggleTooth} />
          </div>
        </div>

        {/* Items table */}
        <div className="space-y-2">
          <div className="hidden md:grid grid-cols-[1fr_70px_100px_140px_100px_60px] gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>Shërbimi</span><span>Sasia</span><span>Çmimi</span><span>Zbritje</span><span>Totali</span><span />
          </div>
          {rows.map((r, idx) => {
            const showSectionHeader = idx === 0 || rows[idx - 1].section !== r.section;
            return (
              <div key={r._key} className="group/row">
                {showSectionHeader && (
                  <div className="flex items-center gap-2 mt-3 mb-1.5 bg-[hsl(38,62%,52%)]/15 border border-[hsl(38,62%,52%)]/30 rounded-lg px-2 py-1.5">
                    <GripVertical className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                    <Input
                      value={r.section}
                      onChange={(e) => updateRow(r._key, { section: e.target.value })}
                      placeholder="Emri i seksionit (p.sh. Upper Jaw)"
                      list="section-presets"
                      className="h-7 text-xs font-bold max-w-xs bg-transparent border-none focus-visible:ring-1"
                    />
                  </div>
                )}
                <div className="grid grid-cols-1 md:grid-cols-[1fr_70px_100px_140px_100px_60px] gap-2 items-center bg-muted/30 rounded-lg p-2 md:p-1.5">
                  <Input
                    placeholder="Shërbimi (p.sh. Implant dentar)"
                    value={r.service}
                    onChange={(e) => updateRow(r._key, { service: e.target.value })}
                    className="h-8 text-sm"
                  />
                  <Input
                    placeholder="1"
                    value={r.qty}
                    onChange={(e) => updateRow(r._key, { qty: e.target.value })}
                    className="h-8 text-sm"
                  />
                  <Input
                    placeholder={`${CURRENCY_SYMBOLS[currency]}0`}
                    value={r.unit_price}
                    onChange={(e) => updateRow(r._key, { unit_price: e.target.value })}
                    className="h-8 text-sm"
                  />
                  <div className="flex items-center gap-1">
                    <Checkbox
                      checked={!!r.discountEnabled}
                      onCheckedChange={(checked) => updateRow(r._key, { discountEnabled: !!checked })}
                      title="Ka zbritje?"
                    />
                    {r.discountEnabled && (
                      <>
                        <Input
                          placeholder="0"
                          value={r.discountValue ?? ""}
                          onChange={(e) => updateRow(r._key, { discountValue: e.target.value })}
                          className="h-8 text-sm w-14"
                        />
                        <button
                          type="button"
                          onClick={() => updateRow(r._key, { discountType: r.discountType === "fixed" ? "percent" : "fixed" })}
                          title="Kalo mes % dhe vlerë fikse"
                          className="h-8 px-1.5 rounded-md border border-border text-xs font-semibold text-muted-foreground hover:bg-muted flex items-center gap-0.5 shrink-0"
                        >
                          {r.discountType === "fixed" ? CURRENCY_SYMBOLS[currency] : <Percent className="w-3 h-3" />}
                        </button>
                      </>
                    )}
                  </div>
                  <Input
                    placeholder={`${CURRENCY_SYMBOLS[currency]}0`}
                    value={r.discountEnabled && r.discountValue ? String(rowDiscountedTotal(r)) : r.total}
                    onChange={(e) => updateRow(r._key, { total: e.target.value })}
                    readOnly={!!r.discountEnabled && !!r.discountValue}
                    title={r.discountEnabled && r.discountValue ? "Totali pas zbritjes (llogaritet automatikisht)" : undefined}
                    className={cn(
                      "h-8 text-sm font-semibold",
                      r.discountEnabled && r.discountValue && "bg-muted/60 cursor-default"
                    )}
                  />
                  <div className="flex items-center gap-1 justify-self-end md:justify-self-center">
                    <button
                      onClick={() => insertRowAfter(r._key)}
                      title="Shto rresht poshtë këtij"
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => removeRow(r._key)}
                      title="Fshi këtë rresht"
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-muted-foreground hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          <datalist id="section-presets">
            {SECTION_PRESETS.map((s) => <option key={s} value={s} />)}
          </datalist>

          <div className="flex flex-wrap gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={() => addRow()}>
              <Plus className="w-3.5 h-3.5 mr-1.5" />Shto rresht
            </Button>
            <Button variant="outline" size="sm" onClick={() => addRow(`Seksion i ri ${rows.length + 1}`)}>
              <Plus className="w-3.5 h-3.5 mr-1.5" />Shto seksion të ri
            </Button>
          </div>
        </div>

        <div>
          <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Shënime (opsionale)</Label>
          <Textarea className="mt-1 resize-none" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Shënime shtesë për pacientin..." />
        </div>

        <div className="space-y-3 pt-2 border-t border-border">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground pt-3">Kontakt (shfaqet në fund të PDF-së)</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs text-muted-foreground">Kontakti</Label>
              <Input className="mt-1" value={contactLine} onChange={(e) => setContactLine(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Email</Label>
              <Input className="mt-1" value={emailLine} onChange={(e) => setEmailLine(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs text-muted-foreground">Website</Label>
              <Input className="mt-1" value={websiteLine} onChange={(e) => setWebsiteLine(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="space-y-2 pt-2 border-t border-border">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground pt-3">Shërbimet e përfshira (zgjidh çfarë shfaqet në PDF)</p>
          {servicesChecklist.map((item, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <Checkbox
                className="mt-2.5"
                checked={item.checked}
                onCheckedChange={(checked) => updateChecklistItem(idx, { checked: !!checked })}
              />
              <Textarea
                className="resize-none min-h-9 text-sm"
                rows={1}
                value={item.text}
                onChange={(e) => updateChecklistItem(idx, { text: e.target.value })}
              />
              <button
                onClick={() => removeChecklistItem(idx)}
                title="Fshi këtë rresht"
                className="w-8 h-8 mt-0.5 rounded-lg flex items-center justify-center text-muted-foreground hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={addChecklistItem}>
            <Plus className="w-3.5 h-3.5 mr-1.5" />Shto shërbim
          </Button>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-border">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Totali</p>
            <p className="text-2xl font-bold">{CURRENCY_SYMBOLS[currency]}{grandTotal.toLocaleString()}</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={saveQuote} disabled={saving}>
              <Save className="w-4 h-4 mr-2" />{saving ? "Duke ruajtur..." : "Ruaj"}
            </Button>
            <Button onClick={() => openLanguagePicker("live")} disabled={generating} className="bg-[hsl(25,12%,26%)] hover:bg-[hsl(25,12%,18%)] text-white">
              <Download className="w-4 h-4 mr-2" />{generating ? "Duke krijuar..." : "Shkarko PDF"}
            </Button>
            <Button onClick={() => openLanguagePicker("test")} disabled={generating} variant="outline">
              <Download className="w-4 h-4 mr-2" />{generating ? "Duke krijuar..." : "Shkarko PDF Test"}
            </Button>
          </div>
        </div>
      </div>

      {quoteId && (
        <button
          onClick={() => setDeleteQuoteId(quoteId)}
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-red-500 transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          Fshi këtë preventiv
        </button>
      )}

      <ConfirmDialog
        open={!!deleteQuoteId}
        title="Fshi preventivin"
        description="Jeni të sigurt që doni të fshini këtë preventiv? Ky veprim nuk mund të kthehet."
        onConfirm={deleteQuote}
        onCancel={() => setDeleteQuoteId(null)}
      />

      {/* Dialog: pick PDF language */}
      <Dialog open={langDialogOpen} onOpenChange={setLangDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Languages className="w-4 h-4" />
              Zgjidh gjuhën e PDF-së
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-2 pt-1">
            {LANGUAGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                onClick={() => downloadPdf(opt.value)}
                disabled={generating}
                className="flex items-center gap-3 p-3 rounded-xl border border-border bg-card hover:bg-muted/50 transition-colors text-left disabled:opacity-50"
              >
                <span className="text-xl">{opt.flag}</span>
                <span className="font-semibold text-sm">{opt.label}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
