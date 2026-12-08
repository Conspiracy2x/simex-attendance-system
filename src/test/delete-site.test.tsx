import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeleteSiteDialog } from "@/components/site-office/delete-site-dialog";
import type { Site } from "@/lib/site-office";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  isAdmin: true,
  ready: true,
  jobs: [] as { siteId: string; status: string }[],
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/components/site-office/context", () => ({
  useSiteOffice: () => ({ isAdmin: mocks.isAdmin }),
}));
vi.mock("@/components/site-office/submit-queue", () => ({
  useSubmitQueue: () => ({ ready: mocks.ready, jobs: mocks.jobs }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));

const site = { id: "site-to-delete", name: "Unused site", code: "EMPTY" } as Site;
function mount() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const close = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <DeleteSiteDialog site={site} onClose={close} />
    </QueryClientProvider>,
  );
  return { close, invalidate };
}
beforeEach(() => {
  mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  mocks.isAdmin = true;
  mocks.ready = true;
  mocks.jobs = [];
});
afterEach(cleanup);

describe("Site deletion", () => {
  it("does not delete until confirmed and cancel never writes", () => {
    const { close } = mount();
    expect(mocks.rpc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalledOnce();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("deletes only the confirmed site and refreshes site data", async () => {
    const { close, invalidate } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Delete site" }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("delete_site", {
      _site_id: "site-to-delete",
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["site-office"] });
  });
  it("keeps a site with protected history when the database refuses deletion", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: "This site has workers or history." },
    });
    const { close, invalidate } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Delete site" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete site" })).toBeEnabled());
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });
  it("does not delete a site with unconfirmed captures", () => {
    mocks.jobs = [{ siteId: site.id, status: "waiting" }];
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Delete site" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not expose deletion to Managers", () => {
    mocks.isAdmin = false;
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Delete site" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
