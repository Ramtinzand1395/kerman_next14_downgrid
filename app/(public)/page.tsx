import type { Metadata } from "next";
import { Suspense } from "react";
import HomeHeroSlider, { EnableCourierHeroSlide } from "./components/landing/HomeHeroSlider";
import { HOME_HERO_SLIDES } from "./components/landing/home-hero-slides";
import { CampaignBannerSlot, CampaignTimerSlot } from "@/app/components/campaigns/CampaignSurfaces";
import LandingHome from "./components/landing/LandingHome";
import { getLandingData } from "@/lib/landing-data";
import { getAppointmentSettings } from "@/lib/appointments/settings";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

export const dynamic = "force-dynamic";

async function CourierHeroSlide({ enabled }: { enabled: Promise<boolean> }) {
  return (await enabled) ? <EnableCourierHeroSlide /> : null;
}

export default function Home() {
  const data = getLandingData();
  const courierEnabled = getAppointmentSettings()
    .then((settings) => Boolean(settings.courierEnabled))
    .catch((error: unknown) => {
      console.error("Homepage appointment settings error:", error);
      return false;
    });

  return (
    <LandingHome
      data={data}
      courierEnabled={courierEnabled}
      hero={
        <>
        <CampaignTimerSlot slot="above-slider" />
        <HomeHeroSlider allSlides={HOME_HERO_SLIDES}>
          <Suspense fallback={null}>
            <CourierHeroSlide enabled={courierEnabled} />
          </Suspense>
        </HomeHeroSlider>
        <CampaignTimerSlot slot="below-slider" />
        <CampaignBannerSlot slot="mobile" />
        <CampaignTimerSlot slot="home-section" />
        </>
      }
    />
  );
}
