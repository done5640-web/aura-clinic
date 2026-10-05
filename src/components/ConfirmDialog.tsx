import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  /** "destructive" (default): red warning icon + red confirm button, for irreversible/delete actions.
   *  "confirm": neutral green icon + green confirm button, for non-destructive actions (assign, change status). */
  variant?: "destructive" | "confirm";
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open, title, description, confirmLabel, variant = "destructive", onConfirm, onCancel,
}: Props) {
  const isDestructive = variant === "destructive";
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onCancel(); }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <div className="flex items-center gap-3 mb-1">
            <div
              className={cn(
                "w-10 h-10 rounded-full flex items-center justify-center shrink-0",
                isDestructive ? "bg-red-100 dark:bg-red-500/15" : "bg-emerald-100 dark:bg-emerald-500/15"
              )}
            >
              {isDestructive ? (
                <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              )}
            </div>
            <DialogTitle className="text-base">{title}</DialogTitle>
          </div>
          <DialogDescription className="text-sm text-muted-foreground pl-[52px]">
            {description}
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onCancel}>Anulo</Button>
          <Button
            variant={isDestructive ? "destructive" : "default"}
            className={!isDestructive ? "bg-emerald-600 hover:bg-emerald-700 text-white" : undefined}
            onClick={onConfirm}
          >
            {confirmLabel ?? (isDestructive ? "Fshi" : "Konfirmo")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
