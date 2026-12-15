import Image from "next/image";
import Product from "@/model/Product";
import dbConnect from "@/lib/mongodb";
import type { CampaignRecord } from "@/validations/storefront-campaign";
import { CampaignBannerSlot, CampaignLandingGate, CampaignTimerSlot } from "./CampaignSurfaces";
import { CampaignImpression, CampaignLink } from "./analytics";
import { ArchiveRedirect } from "./ArchiveRedirect";

type LandingProduct = {
  _id: { toString(): string }; slug: string; title: string;
  price: number; discountPrice?: number; stock: number; mainImage?: string;
};

export function CampaignArchive({ campaign, preview = false }: { campaign: CampaignRecord; preview?: boolean }) {
  return <section className="mx-auto my-10 max-w-3xl rounded-3xl border bg-white p-8 text-center">
    {!preview && campaign.landing.archive === "redirect" && campaign.landing.redirect &&
      <ArchiveRedirect href={campaign.landing.redirect} />}
    <h1 className="text-2xl font-black">{campaign.landing.title || campaign.name}</h1>
    <p className="mt-4">{campaign.landing.archiveText || "این کمپین پایان یافته است."}</p>
  </section>;
}

export default async function CampaignLanding({ campaign, preview = false }: { campaign: CampaignRecord; preview?: boolean }) {
  const blocks = campaign.landing.blocks.filter((block) => block.enabled);
  const ids = [...new Set(blocks.flatMap((block) => block.type === "products" ? block.products : []))];
  const products = ids.length ? await dbConnect().then(() => Product.find({ _id: { $in: ids }, status: "published", deletedAt: null })
    .select("slug title price discountPrice stock mainImage").maxTimeMS(1500).lean<LandingProduct[]>()).catch(() => []) : [];
  const catalog = new Map(products.map((product) => [String(product._id), product]));
  return <CampaignLandingGate campaign={campaign} archive={<CampaignArchive campaign={campaign} preview={preview} />}>
    <article className="relative min-h-[50vh] px-4 py-8 md:py-12" style={{ background: campaign.colors.background, color: campaign.colors.text }}>
      <CampaignImpression identity={{ id: campaign.id, name: campaign.name, position: "landing" }} landing />
      <div className="mx-auto grid max-w-5xl gap-6">
        <h1 className="text-3xl font-black leading-relaxed md:text-5xl">{campaign.landing.title || campaign.name}</h1>
        {blocks.map((block) => {
          const identity = { id: campaign.id, name: campaign.name, position: "landing-" + block.id };
          const action = {
            order: "/my-profile?step=6", signup: "/auth/login", courier: "/my-profile?step=6&fulfillment=courier",
          }[block.type as "order" | "signup" | "courier"];
          const href = block.href || action;
          if (block.type === "timer") return <CampaignTimerSlot key={block.id} slot="landing" campaignId={campaign.id} />;
          const image = block.image && <Image src={block.image.url} alt={block.title} width={block.image.width}
            height={block.image.height} sizes="(max-width: 1024px) 100vw, 1024px" className="h-auto w-full rounded-2xl" />;
          return <section key={block.id} className="grid gap-3">
            {block.title && <h2 className="text-xl font-black">{block.title}</h2>}
            {block.type === "hero" ? <CampaignBannerSlot slot="landing" category={campaign.slug}>{image}</CampaignBannerSlot> : image}
            {block.body && <p className="whitespace-pre-line leading-8">{block.body}</p>}
            {block.type === "faq" && block.links.map((item, index) => <details key={index} className="rounded-xl border p-3">
              <summary>{item.title}</summary><p className="mt-2">{item.answer}</p>
            </details>)}
            {(block.type === "services" || block.type === "categories") && <ul className="flex flex-wrap gap-3">
              {block.links.map((item, index) => <li key={index}><CampaignLink href={item.href} identity={identity} className="font-bold underline">{item.title}</CampaignLink></li>)}
            </ul>}
            {block.type === "products" && <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {block.products.map((id) => {
                const product = catalog.get(id);
                return product && <li key={id} className="rounded-xl border border-current p-3">
                  <CampaignLink href={"/product/" + product.slug} identity={identity} className="grid gap-2">
                    {product.mainImage && <Image src={product.mainImage} alt="" width={320} height={320} sizes="(max-width: 768px) 50vw, 240px" className="aspect-square w-full rounded bg-white object-contain" />}
                    <b>{product.title}</b>
                    <span>{product.stock > 0 ? (product.discountPrice ?? product.price).toLocaleString("fa-IR") + " تومان" : "ناموجود"}</span>
                  </CampaignLink>
                </li>;
              })}
            </ul>}
            {href && <CampaignLink href={href} identity={identity} className="w-fit rounded-xl bg-white px-5 py-3 font-bold text-slate-950">
              {action && block.title ? block.title : "مشاهده و ادامه"}
            </CampaignLink>}
          </section>;
        })}
      </div>
    </article>
  </CampaignLandingGate>;
}
