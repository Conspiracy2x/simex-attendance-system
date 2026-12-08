import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { useSiteOffice } from "@/components/site-office/context";
import { useSubmitQueue } from "@/components/site-office/submit-queue";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { friendlyError, soKeys, type Site } from "@/lib/site-office";

export function DeleteSiteDialog({ site, onClose }: { site: Site; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { isAdmin } = useSiteOffice();
  const queue = useSubmitQueue();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending =
    !queue.ready || queue.jobs.some((j) => j.siteId === site.id && j.status !== "done");

  const remove = async () => {
    if (!isAdmin || busy || pending) return;
    setBusy(true);
    setError(null);
    try {
      const result = await supabase.rpc("delete_site", { _site_id: site.id });
      if (result.error) throw new Error(result.error.message);
      await queryClient.invalidateQueries({ queryKey: soKeys.all });
      toast.success("Site deleted.");
      onClose();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Delete {site.name}?</DialogTitle>
          <DialogDescription>
            This permanently removes {site.code}. Only an unused site can be deleted. Sites with
            workers, teams or history must be archived from Edit instead.
          </DialogDescription>
        </DialogHeader>
        {pending ? (
          <p role="alert" className="text-sm text-destructive">
            Pending captures must be resolved before deleting this site.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!isAdmin || busy || pending}
            onClick={() => void remove()}
          >
            <Trash2 className="size-4" aria-hidden="true" /> {busy ? "Deleting…" : "Delete site"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
