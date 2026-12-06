import type { Metadata } from "next";
import { Suspense } from "react";
import HomeHeroSlider from "./components/landing/HomeHeroSlider";
import { HOME_HERO_SLIDES } from "./components/landing/home-hero-slides";
import LandingHome from "./components/landing/LandingHome";
import { getLandingData } from "@/lib/landing-data";
import { getAppointmentSettings } from "@/lib/appointments/settings";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

export const dynamic = "force-dynamic";

const defaultHeroSlides = HOME_HERO_SLIDES.filter((slide) => !slide.courierOnly);

async function HomeHero({ courierEnabled }: { courierEnabled: Promise<boolean> }) {
  const slides = (await courierEnabled) ? HOME_HERO_SLIDES : defaultHeroSlides;
  return <HomeHeroSlider slides={slides} />;
}

export default function Home() {
  const data = getLandingData();
  const courierEnabled = getAppointmentSettings().then((settings) =>
    Boolean(settings.courierEnabled),
  );

  return (
    <LandingHome
      data={data}
      courierEnabled={courierEnabled}
      hero={
        <Suspense fallback={<HomeHeroSlider slides={defaultHeroSlides} />}>
          <HomeHero courierEnabled={courierEnabled} />
        </Suspense>
      }
    />
  );
}
