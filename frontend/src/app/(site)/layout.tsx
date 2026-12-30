import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";

/* Marketing pages (overview, docs, help) share the warm site header and footer.
   The trading screen at /trade has its own app shell. */
export default function SiteLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" style={{ flex: 1 }}>
        {children}
      </main>
      <SiteFooter />
    </>
  );
}
