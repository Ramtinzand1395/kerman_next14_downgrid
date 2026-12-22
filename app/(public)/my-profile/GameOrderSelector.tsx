"use client";

import { trackEvent } from "@/lib/analytics/browser";
import { useEffect, useMemo, useRef, useState } from "react";
import Link, { useRouter } from "@/app/components/navigation/NavigationFeedback";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Gamepad2,
  Loader2,
  MapPin,
  PackageOpen,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Truck,
  Wrench,
} from "lucide-react";
import type {
  Fulfillment,
  InstallationType,
  RepairIssue,
  RewardType,
  ServiceType,
  PricingSummary,
} from "@/types/appointments";
import { ButtonLoading, PageLoading } from "@/app/components/loading/LoadingSystem";
import CourierTutorial from "@/app/components/services/CourierTutorial";
import {
  clearAppointmentDraft,
  readAppointmentDraft,
  saveAppointmentDraft,
  type AppointmentWizardDraft,
} from "@/lib/appointments/draft";
import { normalizeAppointmentPhone, validateAppointmentWizard, type WizardField, type WizardIssue } from "@/lib/appointments/wizard-validation";
import { profileRoute } from "@/lib/profileRoutes";

import InstallationGamePicker from "./InstallationGamePicker";
import InstallationGameSummary from "@/app/components/games/InstallationGameSummary";
import ConsoleIcon from "@/app/components/games/ConsoleIcon";
import { installationSize, isCopyCourierInstallation, installationKnownGameTotal, type InstallationGame } from "@/lib/appointments/games";
import { formatPrice } from "@/helpers/Price";

type Step = 1 | 2 | 3 | 4 | 5;
type Slot = { startsAt: string; endsAt: string; time: string; remaining: number; available: boolean };
type CourierWindow = { start: string; end: string; departureTime?: string; departurePassed?: boolean; remaining: number; available: boolean };
type AddressItem = { _id: string; province: string; city: string; address: string; plaque?: string; unit?: string; postalCode?: string };
type CourierPreview = {
  eligible: boolean;
  courierEnabled: boolean;
  reason?: "COURIER_DISABLED" | "OUT_OF_REGION";
  region?: { id: string; title: string; city: string };
  selectedGames?: InstallationGame[];
  copyGameReward?: { freeCount: number; discount: number | null } | null;
  pricing?: PricingSummary & {
    pickupShippingCost: number;
    returnShippingCost: number;
    shippingBaseAmount: number;
    shippingDiscountAmount: number;
    shippingFinalAmount: number;
  };
  reward?: { applicable: boolean; type: string };
};
type Reward = {
  _id: string;
  status: "available" | "reserved" | "redeemed" | "expired" | "revoked";
  expiresAt: string;
  snapshot: {
    title: string;
    eligibleServices: ServiceType[];
    reward: {
      type: RewardType;
      value: number;
      maxDiscountAmount?: number | null;
      minAmount?: number;
      eligibleDevices?: string[];
      eligibleInstallationTypes?: string[];
    };
  };
};
type CreatedAppointment = {
  trackingCode: string;
  startsAt: string;
  fulfillment?: Fulfillment;
  courier?: {
    pickupWindow?: { start: string; end: string };
    pickupDepartureAt?: string;
    addressSnapshot?: AddressItem & { recipientName?: string; recipientPhone?: string };
  };
  pricing?: PricingSummary;
  selectedGames?: InstallationGame[];
};

const services = [
  {
    value: "game_install" as const,
    title: "نصب بازی",
    description: "رزرو مراجعه برای نصب بازی اکانتی یا کپی‌خور",
    icon: Gamepad2,
  },
  {
    value: "repair" as const,
    title: "تعمیرات",
    description: "تحویل دستگاه و بررسی اولیه؛ زمان پایان پس از عیب‌یابی اعلام می‌شود",
    icon: Wrench,
  },
];

const deviceLabels: Record<string, string> = {
  xbox: "Xbox",
  ps5: "PlayStation 5",
  ps4: "PlayStation 4",
  ps2: "PlayStation 2",
  ps1: "PlayStation 1",
  "xbox-series": "Xbox Series",
  "xbox-one": "Xbox One",
};

const installationDeviceIds = new Set(["ps5", "ps4"]);

const issues = [
  { value: "power", label: "روشن‌نشدن" },
  { value: "display", label: "مشکل تصویر" },
  { value: "controller", label: "دسته" },
  { value: "sound", label: "صدا" },
  { value: "overheating", label: "داغ‌شدن" },
  { value: "other", label: "سایر" },
] satisfies Array<{ value: RepairIssue; label: string }>;

const storeAddress = "خیابان ناصریه بین کوچه ۲ و ۴ نبش داروخانه مادر";
const fa = (value: number | string) => String(value).replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);

function persianDate(value: string | Date, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: "Asia/Tehran",
    ...options,
  }).format(new Date(value));
}

function dateKey(date: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function choiceClass(active: boolean) {
  return `rounded-2xl border p-4 text-right outline-none transition focus-visible:ring-4 focus-visible:ring-blue-200 ${
    active
      ? "border-[#001A6E] bg-blue-50 text-[#001A6E] shadow-sm"
      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/50"
  }`;
}

function rewardLabel(reward: Reward) {
  const details = reward.snapshot.reward;
  if (details.type === "free_game") return "یک نصب بازی واجد شرایط رایگان";
  if (details.type === "free_shipping") return "ارسال رایگان";
  if (details.type === "percent") {
    return `${fa(details.value)}٪ تخفیف${details.maxDiscountAmount ? ` تا سقف ${fa(details.maxDiscountAmount.toLocaleString("fa-IR"))} تومان` : ""}`;
  }
  return `${fa(details.value.toLocaleString("fa-IR"))} تومان تخفیف`;
}

function toman(value: number) {
  return value === 0 ? "رایگان" : `${value.toLocaleString("fa-IR")} تومان`;
}

function discountToman(value: number) {
  return value === 0 ? "بدون تخفیف" : `${value.toLocaleString("fa-IR")} تومان`;
}

export default function GameOrderSelector({
  initialFulfillment = null,
}: {
  initialFulfillment?: Fulfillment | null;
}) {
  const reduceMotion = useReducedMotion();
  const router = useRouter();
  const submittingRef = useRef(false);
  const wizardTopRef = useRef<HTMLDivElement | null>(null);
  const scrollAfterNextRef = useRef(false);
  const restoredDraftRef = useRef<AppointmentWizardDraft | null>(null);
  const skipDraftResetEffectsRef = useRef(0);
  const [step, setStep] = useState<Step>(1);
  const [serviceType, setServiceType] = useState<ServiceType | null>(null);
  const [device, setDevice] = useState("");
  const [installationType, setInstallationType] = useState<InstallationType | "">("");
  const [selectedGames, setSelectedGames] = useState<InstallationGame[]>([]);
  const [repairIssue, setRepairIssue] = useState<RepairIssue | "">("");
  const [fulfillment, setFulfillment] = useState<Fulfillment | null>(initialFulfillment);
  const [supportedDeviceIds, setSupportedDeviceIds] = useState<string[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState("");
  const [description, setDescription] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState("");
  const [addresses, setAddresses] = useState<AddressItem[]>([]);
  const [addressesLoading, setAddressesLoading] = useState(true);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [courierSupported, setCourierSupported] = useState(false);
  const [courierBookingDays, setCourierBookingDays] = useState(14);
  const [courierWindows, setCourierWindows] = useState<CourierWindow[]>([]);
  const [selectedCourierWindow, setSelectedCourierWindow] = useState<CourierWindow | null>(null);
  const [courierLoading, setCourierLoading] = useState(false);
  const [courierError, setCourierError] = useState("");
  const [courierPreview, setCourierPreview] = useState<CourierPreview | null>(null);
  const [courierPreviewLoading, setCourierPreviewLoading] = useState(false);
  const [courierPreviewError, setCourierPreviewError] = useState("");
  const [courierQuoteRevision, setCourierQuoteRevision] = useState(0);
  const [availabilityReload, setAvailabilityReload] = useState(0);
  const [customerName, setCustomerName] = useState("");
  const [phone, setPhone] = useState("");
  const [profileLoading, setProfileLoading] = useState(true);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [selectedRewardId, setSelectedRewardId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [attemptedSteps, setAttemptedSteps] = useState<number[]>([]);
  const [touchedFields, setTouchedFields] = useState<WizardField[]>([]);
  const pendingFocusRef = useRef<WizardField | null>(null);
  const [created, setCreated] = useState<CreatedAppointment | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const allowsCopyPricing = isCopyCourierInstallation({ fulfillment: "courier", serviceType, device, installationType });

  const dates = useMemo(
    () =>
      Array.from({ length: 21 }, (_, index) => {
        const date = new Date();
        date.setDate(date.getDate() + index);
        return { key: dateKey(date), date };
      }),
    [],
  );

  useEffect(() => {
    const draft = readAppointmentDraft(sessionStorage);
    if (!draft) return;
    restoredDraftRef.current = draft;
    skipDraftResetEffectsRef.current = 2;
    setStep(draft.step);
    setServiceType(draft.serviceType);
    setDevice(draft.device);
    setInstallationType(draft.installationType);
    setSelectedGames(draft.selectedGames || []);
    setRepairIssue(draft.repairIssue);
    setFulfillment(draft.fulfillment);
    setDescription(draft.description);
    setSelectedDate(draft.selectedDate);
    setSelectedAddressId(draft.newAddressId || draft.selectedAddressId);
    setIdempotencyKey(draft.idempotencyKey);
    clearAppointmentDraft(sessionStorage);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      fetch("/api/profile/account", { cache: "no-store" }),
      fetch("/api/profile/visit-rewards", { cache: "no-store" }),
      fetch("/api/profile/address", { cache: "no-store" }),
      fetch(`/api/profile/appointments/courier-availability?date=${dates[0]?.key}`, { cache: "no-store" }),
    ])
      .then(results => results.map(result => result.status === "fulfilled" ? result.value : Response.error()))
      .then(async (responses) => {
        // A failed optional endpoint must not prevent saved addresses or contact details from loading.
        const [profileResponse, rewardsResponse, addressesResponse, courierResponse] = await Promise.all(
          responses.map(async response => ({ ok: response.ok, payload: await response.json().catch(() => null) })),
        );
        if (!active) return;
        if (responses[0].status === 401) {
          if (restoredDraftRef.current) saveAppointmentDraft(sessionStorage, restoredDraftRef.current);
          router.replace(`/auth/login?callbackUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`);
          return;
        }
        if (profileResponse.ok) {
          const profile = profileResponse.payload || {};
          setCustomerName(profile.username || "کاربر");
          setPhone(normalizeAppointmentPhone(profile.mobile || ""));
        }
        if (rewardsResponse.ok) {
          const payload = rewardsResponse.payload;
          const nextRewards = Array.isArray(payload?.data?.rewards) ? payload.data.rewards : [];
          setRewards(nextRewards);
          const restoredRewardId = restoredDraftRef.current?.selectedRewardId;
          if (restoredRewardId && nextRewards.some((reward: Reward) => reward._id === restoredRewardId)) {
            setSelectedRewardId(restoredRewardId);
          }
        }
        if (addressesResponse.ok) {
          const payload = addressesResponse.payload;
          const nextAddresses = Array.isArray(payload) ? payload : [];
          setAddresses(nextAddresses);
          const restoredAddressId =
            restoredDraftRef.current?.newAddressId || restoredDraftRef.current?.selectedAddressId;
          if (restoredAddressId && nextAddresses.some((address: AddressItem) => address._id === restoredAddressId)) {
            setSelectedAddressId(restoredAddressId);
          } else {
            // Preserve an explicit selection if it is still available; otherwise default to the first address.
            setSelectedAddressId((current) =>
              nextAddresses.some((address: AddressItem) => address._id === current)
                ? current
                : (nextAddresses[0]?._id || "")
            );
          }
        }
        if (courierResponse.ok) {
          const payload = courierResponse.payload;
          const enabled = Boolean(payload?.settings?.courierEnabled);
          setCourierSupported(enabled);
          if (!enabled) setFulfillment((current) => current === "courier" ? null : current);
          setCourierBookingDays(Number(payload?.settings?.bookingDaysAhead) || 14);
        }
      })
      .finally(() => {
        if (active) {
          setProfileLoading(false);
          setAddressesLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [dates, router]);

  useEffect(() => {
    if (!serviceType && restoredDraftRef.current && skipDraftResetEffectsRef.current > 0) return;
    const restoring = serviceType && skipDraftResetEffectsRef.current > 0;
    if (restoring) {
      skipDraftResetEffectsRef.current -= 1;
    } else {
      setDevice("");
      if (serviceType !== "game_install") setInstallationType("");
      if (serviceType !== "repair") setRepairIssue("");
      setSupportedDeviceIds([]);
      setDevicesError("");
    }
    if (!serviceType) return;
    const controller = new AbortController();
    setDevicesLoading(true);
    const firstDate = dates[0]?.key;
    fetch(
      `/api/profile/appointments/availability?serviceType=${serviceType}&date=${firstDate}`,
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "فهرست دستگاه‌ها دریافت نشد؛ دوباره تلاش کنید.");
        const ids = Array.isArray(payload?.settings?.supportedDevices)
          ? payload.settings.supportedDevices.filter((item: unknown): item is string => typeof item === "string")
          : [];
        setSupportedDeviceIds(ids);
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name !== "AbortError") {
          setDevicesError("فهرست دستگاه‌های قابل پذیرش دریافت نشد.");
        }
      })
      .finally(() => setDevicesLoading(false));
    return () => controller.abort();
  }, [dates, serviceType]);

  useEffect(() => {
    if (!serviceType && restoredDraftRef.current && skipDraftResetEffectsRef.current > 0) return;
    if (serviceType && device && skipDraftResetEffectsRef.current > 0) {
      skipDraftResetEffectsRef.current -= 1;
      return;
    }
    setSelectedDate("");
    setSelectedSlot(null);
    setSlots([]);
    setSelectedRewardId("");
    setSelectedCourierWindow(null);
  }, [serviceType, device]);

  useEffect(() => {
    setSelectedSlot(null);
    if (fulfillment !== "in_store" || !serviceType || !selectedDate) {
      setSlots([]);
      return;
    }
    const controller = new AbortController();
    setSlotsLoading(true);
    setSlotsError("");
    fetch(
      `/api/profile/appointments/availability?serviceType=${serviceType}&date=${selectedDate}`,
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "زمان‌های آزاد دریافت نشدند؛ روز دیگری را انتخاب یا دوباره تلاش کنید.");
        const nextSlots = Array.isArray(data.slots) ? data.slots : [];
        setSlots(nextSlots);
        const restored = restoredDraftRef.current?.selectedSlot;
        if (restored) {
          setSelectedSlot(nextSlots.find((slot: Slot) => slot.startsAt === restored.startsAt) || null);
          if (restoredDraftRef.current) restoredDraftRef.current.selectedSlot = null;
        }
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name !== "AbortError") {
          setSlotsError("ساعت‌های آزاد دریافت نشد. دوباره تلاش کنید.");
        }
      })
      .finally(() => setSlotsLoading(false));
    return () => controller.abort();
  }, [availabilityReload, fulfillment, serviceType, selectedDate]);

  useEffect(() => {
    setSelectedCourierWindow(null);
    if (fulfillment !== "courier" || !selectedDate) {
      setCourierWindows([]);
      return;
    }
    const controller = new AbortController();
    setCourierLoading(true);
    setCourierError("");
    fetch(`/api/profile/appointments/courier-availability?date=${selectedDate}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || "بازه‌های دریافت پیک بارگذاری نشدند؛ دوباره تلاش کنید.");
        const enabled = Boolean(payload?.settings?.courierEnabled);
        setCourierSupported(enabled);
        if (!enabled) setFulfillment((current) => current === "courier" ? null : current);
        setCourierBookingDays(Number(payload?.settings?.bookingDaysAhead) || 14);
        const nextWindows = Array.isArray(payload?.windows) ? payload.windows : [];
        setCourierWindows(nextWindows);
        const restored = restoredDraftRef.current?.selectedCourierWindow;
        if (restored) {
          setSelectedCourierWindow(
            nextWindows.find(
              (window: CourierWindow) =>
                window.start === restored.start && window.end === restored.end,
            ) || null,
          );
          if (restoredDraftRef.current) restoredDraftRef.current.selectedCourierWindow = null;
        }
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name !== "AbortError") setCourierError(reason.message);
      })
      .finally(() => setCourierLoading(false));
    return () => controller.abort();
  }, [fulfillment, selectedDate]);

  useEffect(() => {
    setCourierPreview(null);
    setCourierPreviewError("");
    setCourierPreviewLoading(false);
    const isInStoreCopy = fulfillment === "in_store" && allowsCopyPricing && selectedGames.length > 0;
    if (!isInStoreCopy && (fulfillment !== "courier" || !selectedAddressId || !serviceType)) return;

    const controller = new AbortController();
    setCourierPreviewLoading(true);
    fetch("/api/profile/appointments/courier-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fulfillment,
        addressId: isInStoreCopy ? undefined : selectedAddressId,
        serviceType,
        device,
        installationType: installationType || null,
        selectedGames: allowsCopyPricing
          ? selectedGames.map(({ platform, gameId }) => ({ platform, gameId })) : [],
        selectedRewardId: selectedRewardId || null,
      }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || (isInStoreCopy ? "تخفیف نصب بررسی نشد." : "هزینه پیک محاسبه نشد؛ آدرس را دوباره انتخاب کنید."));
        if (controller.signal.aborted) return;
        setCourierPreview(payload as CourierPreview);
        if (isInStoreCopy) return;
        const enabled = Boolean(payload.courierEnabled);
        setCourierSupported(enabled);
        if (!enabled) setFulfillment((current) => current === "courier" ? null : current);
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name !== "AbortError") {
          setCourierPreviewError(reason.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCourierPreviewLoading(false);
      });

    return () => controller.abort();
  }, [allowsCopyPricing, courierQuoteRevision, device, fulfillment, installationType, selectedAddressId, selectedGames, selectedRewardId, serviceType]);

  const usableRewards = useMemo(
    () =>
      rewards.filter((reward) => {
        if (reward.status !== "available" || !serviceType) return false;
        if (!reward.snapshot.eligibleServices.includes(serviceType)) return false;
        const details = reward.snapshot.reward;
        if (details.type === "free_shipping") return fulfillment === "courier";
        if (details.eligibleDevices?.length && !details.eligibleDevices.includes(device)) return false;
        if (
          details.eligibleInstallationTypes?.length &&
          (!installationType || !details.eligibleInstallationTypes.includes(installationType))
        ) return false;
        return true;
      }),
    [device, fulfillment, installationType, rewards, serviceType],
  );

  useEffect(() => {
    if (selectedRewardId && !usableRewards.some((reward) => reward._id === selectedRewardId)) {
      setSelectedRewardId("");
    }
  }, [selectedRewardId, usableRewards]);

  const selectedAddress = addresses.find((item) => item._id === selectedAddressId);

  const installationTypeAvailable =
    serviceType === "game_install" && installationDeviceIds.has(device);
  const validationIssues = validateAppointmentWizard({
    serviceType, device, installationType, repairIssue, description,
    gameCount: selectedGames.length, fulfillment, hasAddress: Boolean(selectedAddress),
    previewLoading: courierPreviewLoading, previewEligible: Boolean(courierPreview?.eligible),
    previewError: courierPreviewError, selectedDate,
    hasTime: fulfillment === "courier" ? Boolean(selectedCourierWindow?.available) : Boolean(selectedSlot?.available),
    timeLoading: fulfillment === "courier" ? courierLoading : slotsLoading,
    timeError: fulfillment === "courier" ? courierError : slotsError,
  });
  const fieldError = (field: WizardField) => validationIssues.find(issue =>
    issue.field === field && (attemptedSteps.includes(issue.step) || touchedFields.includes(field)))?.message;
  const touchField = (field: WizardField) => setTouchedFields(current => current.includes(field) ? current : [...current, field]);
  const fieldProps = (field: WizardField) => ({
    id: `appointment-${field}`,
    "aria-invalid": Boolean(fieldError(field)),
    "aria-describedby": fieldError(field) ? `appointment-${field}-error` : undefined,
  });
  const renderFieldError = (field: WizardField) => fieldError(field) ? (
    <p id={`appointment-${field}-error`} role="alert" className="mt-2 text-sm font-normal text-rose-700">{fieldError(field)}</p>
  ) : null;
  const focusInvalidField = () => {
    const field = pendingFocusRef.current;
    if (!field) return;
    const element = document.getElementById(`appointment-${field}`);
    if (!element) return;
    const control = element.matches("input, textarea") ? element : element.querySelector<HTMLElement>("input, textarea, button:not(:disabled)") || element;
    element.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    if (!control.matches("input, textarea, button")) control.tabIndex = -1;
    control.focus({ preventScroll: true });
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) control.select();
    pendingFocusRef.current = null;
  };
  const showValidation = (issues: WizardIssue[]) => {
    if (!issues.length) return false;
    setAttemptedSteps(current => [...new Set([...current, ...issues.map(issue => issue.step)])]);
    pendingFocusRef.current = issues[0].field;
    if (step !== issues[0].step) setStep(issues[0].step);
    else requestAnimationFrame(focusInvalidField);
    return true;
  };
  const selectedService = services.find((item) => item.value === serviceType);

  useEffect(() => {
    if (!scrollAfterNextRef.current) return;
    scrollAfterNextRef.current = false;
    const frame = requestAnimationFrame(() => {
      wizardTopRef.current?.scrollIntoView({
        behavior: reduceMotion ? "auto" : "smooth",
        block: "start",
      });
      wizardTopRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [reduceMotion, step]);

  const steps: Array<{ number: Step; label: string }> = [
    { number: 1, label: "خدمت و دستگاه" },
    ...(serviceType === "game_install" ? [{ number: 2 as Step, label: "انتخاب بازی" }] : []),
    { number: 3, label: "روش دریافت" },
    { number: 4, label: "روز و ساعت" },
    { number: 5, label: "تأیید و ثبت" },
  ];
  const previousStep = () => {
    scrollAfterNextRef.current = true;
    setStep((value) => value === 3 && serviceType !== "game_install" ? 1 : Math.max(1, value - 1) as Step);
  };

  function chooseDevice(next: string) {
    if (next !== device) { setSelectedGames([]); setInstallationType(""); }
    setDevice(next);
  }
  function chooseInstallationType(next: InstallationType) {
    if (next !== installationType) setSelectedGames([]);
    setInstallationType(next);
  }

  const advanceStep = () => {
    if (showValidation(validationIssues.filter(issue => issue.step === step))) return;
    scrollAfterNextRef.current = true;
    setStep((value) => value === 1 && serviceType !== "game_install" ? 3 : Math.min(5, value + 1) as Step);
  };

  const persistDraft = () => {
    const key = idempotencyKey || crypto.randomUUID();
    if (!idempotencyKey) setIdempotencyKey(key);
    saveAppointmentDraft(sessionStorage, {
      step,
      serviceType,
      device,
      installationType,
      selectedGames,
      repairIssue,
      fulfillment,
      description,
      selectedDate,
      selectedSlot: selectedSlot
        ? { startsAt: selectedSlot.startsAt, endsAt: selectedSlot.endsAt, time: selectedSlot.time }
        : null,
      selectedCourierWindow: selectedCourierWindow
        ? { start: selectedCourierWindow.start, end: selectedCourierWindow.end }
        : null,
      selectedAddressId,
      selectedRewardId,
      customerName,
      phone,
      idempotencyKey: key,
    });
  };
  const openAddressManagement = () => {
    persistDraft();
    router.push(profileRoute("addresses"));
  };
  const loginToContinue = () => {
    persistDraft();
    router.push(`/auth/login?callbackUrl=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  };

  const submit = async () => {
    if (submittingRef.current) return;
    if (showValidation(validationIssues)) return;
    if (!serviceType || !fulfillment) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    const key = idempotencyKey || crypto.randomUUID();
    if (!idempotencyKey) setIdempotencyKey(key);
    try {
      const response = await fetch("/api/profile/appointments", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({
          clientRequestKey: key,
          serviceType,
          device,
          installationType: installationTypeAvailable ? installationType : null,
          selectedGames: serviceType === "game_install" ? selectedGames.map(({ platform, gameId }) => ({ platform, gameId })) : [],
          repairIssue: serviceType === "repair" ? repairIssue : null,
          description,
          selectedRewardId: selectedRewardId || null,
          fulfillment,
          ...(fulfillment === "in_store" && selectedSlot
            ? { startsAt: selectedSlot.startsAt }
            : fulfillment === "courier" && selectedCourierWindow
              ? {
                  addressId: selectedAddressId,
                  pickupDate: selectedDate,
                  ...(courierPreview?.selectedGames && { expectedGameTotal: courierPreview.pricing?.serviceBaseAmount ?? null }),
                  pickupWindow: {
                    start: selectedCourierWindow.start,
                    end: selectedCourierWindow.end,
                  },
                }
              : {}),
        }),
      });
      if (response.status === 401) { loginToContinue(); return; }
      if (response.status === 409 && courierPreview?.selectedGames) setCourierQuoteRevision((revision) => revision + 1);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "درخواست ثبت نشد؛ اطلاعات را بررسی و دوباره تلاش کنید.");
      clearAppointmentDraft(sessionStorage);
      if (fulfillment === "courier") {
        if (response.status === 201) trackEvent("courier_request_submitted", { service_type: serviceType });
        router.replace("/my-profile/services", { scroll: true });
        return;
      }
      setCreated(payload.appointment as CreatedAppointment);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "درخواست ثبت نشد؛ دوباره تلاش کنید.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (profileLoading) return <PageLoading label="در حال آماده‌سازی ثبت درخواست…" />;

  if (created) {
    return (
      <section className="overflow-hidden rounded-3xl border border-emerald-200 bg-white shadow-sm">
        <div className="bg-gradient-to-l from-emerald-600 to-teal-500 px-5 py-8 text-center text-white md:px-10">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white/20">
            <Check className="h-9 w-9" />
          </span>
          <h1 className="mt-4 text-2xl font-black">{created.fulfillment === "courier" ? "درخواست پیک شما ثبت شد" : "نوبت شما ثبت شد"}</h1>
          <p className="mt-2 text-emerald-50">این کد را برای پیگیری نگه دارید</p>
          <p className="mt-4 font-mono text-2xl font-black tracking-wider" dir="ltr">
            {created.trackingCode}
          </p>
        </div>
        <div className="grid gap-4 p-5 md:grid-cols-2 md:p-8">
          <div className="rounded-2xl bg-slate-50 p-4">
            <p className="text-xs text-slate-500">{created.fulfillment === "courier" ? "زمان دریافت دستگاه" : "زمان مراجعه"}</p>
            <p className="mt-2 font-bold text-slate-900">
              {persianDate(created.startsAt, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </p>
          </div>
          {created.fulfillment === "courier" ? (
            <div className="rounded-2xl bg-slate-50 p-4">
              <p className="text-xs text-slate-500">هزینه پیک</p>
              <p className="mt-2 font-bold text-slate-900">{created.pricing?.shippingFinalAmount !== undefined ? toman(created.pricing.shippingFinalAmount) : "هزینه در پاسخ سامانه اعلام نشد"}</p>
              {created.courier?.pickupDepartureAt && <p className="mt-1 text-sm font-bold">
                حرکت برنامه‌ریزی‌شدهٔ پیک {persianDate(created.courier.pickupDepartureAt, { hour: "2-digit", minute: "2-digit" })}
              </p>}
              <p className="mt-1 text-sm text-slate-700">{created.pricing?.finalAmount != null
                ? `جمع سفارش ${formatPrice(created.pricing.finalAmount)} تومان` : "مبلغ خدمت پس از بررسی مشخص می‌شود."}</p>
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs text-slate-500">آدرس فروشگاه</p><p className="mt-2 text-sm font-bold leading-7 text-slate-900">{storeAddress}</p></div>
          )}
          {created.selectedGames?.length ? <div className="md:col-span-2"><InstallationGameSummary games={created.selectedGames} showPrices={created.selectedGames.some(game => game.platform === "copy" || game.platform === "ps5Copy")} /></div> : null}
          <Link href="/my-profile/services" className="md:col-span-2 flex min-h-12 items-center justify-center rounded-2xl bg-[#001A6E] px-5 font-bold text-white">
            مشاهده نوبت‌های من
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section dir="rtl" className="relative min-w-0 max-w-full pb-24 [overflow-wrap:anywhere] lg:pb-0">
      <div className="mb-5 overflow-hidden rounded-3xl bg-[#001A6E] p-5 text-white shadow-xl shadow-blue-950/10 md:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-blue-200">دریافت خدمات کرمان آتاری</p>
            <h1 className="mt-2 text-2xl font-black md:text-3xl">دریافت نوبت</h1>
            <p className="mt-2 max-w-2xl text-sm leading-7 text-blue-100">
              خدمت، دستگاه و روش دریافت را انتخاب کنید؛ ظرفیت‌ها مستقیماً از سامانه خوانده می‌شوند.
            </p>
          </div>
        </div>
        <ol className={`mt-6 grid gap-2 ${serviceType === "game_install" ? "grid-cols-5" : "grid-cols-4"}`} aria-label="مراحل ثبت نوبت">
          {steps.map(({ label, number }, index) => {
            return (
              <li key={label} className="min-w-0">
                <div className={`h-1 rounded-full ${step >= number ? "bg-cyan-300" : "bg-white/20"}`} />
                <p className={`mt-2 truncate text-[11px] sm:text-xs ${step === number ? "font-black text-white" : "text-blue-200"}`}>
                  {fa(index + 1)}. {label}
                </p>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div ref={wizardTopRef} tabIndex={-1} className="min-w-0 scroll-mt-28 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm outline-none md:p-6">
          <aside className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-blue-100 bg-blue-50 p-4">
            <div>
              <h2 className="text-sm font-bold text-blue-950">بازی موردنظرت رو پیدا نمی‌کنی؟</h2>
              <p className="mt-1 text-sm leading-6 text-slate-700">اگه بازی موردنظرت توی لیست نیست یا برای ثبت سفارش مشکلی داری، به پشتیبانی کرمان آتاری پیام بده تا راهنماییت کنیم.</p>
            </div>
            <Link href={profileRoute("conversations", { topic: "appointment" })} onClick={persistDraft}
              className="rounded-xl bg-blue-900 px-4 py-2 text-sm font-bold text-white">
              ارسال پیام به پشتیبانی
            </Link>
          </aside>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={step}
              onAnimationComplete={focusInvalidField}
              initial={reduceMotion ? false : { opacity: 0, x: -14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, x: 14 }}
              transition={{ duration: 0.18 }}
            >
              {step === 1 && (
                <div className="space-y-7">
                  {courierSupported && fulfillment === "courier" && <CourierTutorial />}
                  <div>
                    <h2 className="text-xl font-black text-slate-950">چه خدمتی نیاز دارید؟</h2>
                    <p className="mt-1 text-sm text-slate-500">هر زمان انتخاب را عوض کنید، زمان وابسته پاک می‌شود.</p>
                    <div {...fieldProps("serviceType")} className="mt-4 grid gap-3 sm:grid-cols-2">
                      {services.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button key={item.value} type="button" aria-pressed={serviceType === item.value} onClick={() => { if (item.value !== serviceType) setSelectedGames([]); setServiceType(item.value); }} className={choiceClass(serviceType === item.value)}>
                            <Icon className="h-7 w-7" />
                            <strong className="mt-3 block">{item.title}</strong>
                            <span className="mt-1 block text-xs leading-6 text-slate-500">{item.description}</span>
                          </button>
                        );
                      })}
                    </div>
                    {renderFieldError("serviceType")}
                  </div>

                  {serviceType && (
                    <div {...fieldProps("device")}>
                      <h3 className="font-black text-slate-900">دستگاه</h3>
                    {devicesLoading ? (
                      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="در حال دریافت دستگاه‌ها">
                        {[0, 1, 2, 3].map((item) => <div key={item} className="h-24 animate-pulse rounded-2xl bg-slate-100" />)}
                      </div>
                    ) : devicesError ? (
                      <div role="alert" className="mt-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{devicesError}</div>
                    ) : supportedDeviceIds.length === 0 ? (
                      <div className="mt-3 rounded-2xl border border-dashed border-slate-300 p-5 text-sm text-slate-500">دستگاهی برای این خدمت اعلام نشده است.</div>
                    ) : (
                      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4">
                        {supportedDeviceIds.map((item) => (
                          <button key={item} type="button" aria-pressed={device === item} onClick={() => chooseDevice(item)} className={choiceClass(device === item)}>
                            <ConsoleIcon device={item} />
                            <span className="mt-2 block text-sm font-bold">{deviceLabels[item] || item}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {renderFieldError("device")}
                    </div>
                  )}

                  {installationTypeAvailable && (
                    <fieldset {...fieldProps("installationType")}>
                      <legend className="font-black text-slate-900">نوع نصب</legend>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <button type="button" aria-pressed={installationType === "account"} onClick={() => chooseInstallationType("account")} className={choiceClass(installationType === "account")}>
                          <strong>اکانتی / قانونی</strong>
                          <span className="mt-1 block text-xs text-slate-500">هزینه اکانت جداگانه و پس از بررسی مشخص می‌شود.</span>
                        </button>
                        <button type="button" aria-pressed={installationType === "copy"} onClick={() => chooseInstallationType("copy")} className={choiceClass(installationType === "copy")}>
                          <strong>کپی‌خور</strong>
                          <span className="mt-1 block text-xs text-slate-500">فقط برای دستگاه و شرایط فنی واجد شرایط.</span>
                        </button>
                      </div>
                      {renderFieldError("installationType")}
                    </fieldset>
                  )}

                  {serviceType === "repair" && device && (
                    <fieldset {...fieldProps("repairIssue")}>
                      <legend className="font-black text-slate-900">مشکل دستگاه</legend>
                      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {issues.map((item) => (
                          <button key={item.value} type="button" aria-pressed={repairIssue === item.value} onClick={() => setRepairIssue(item.value)} className={choiceClass(repairIssue === item.value)}>
                            <span className="text-sm font-bold">{item.label}</span>
                          </button>
                        ))}
                      </div>
                      {renderFieldError("repairIssue")}
                      <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-6 text-amber-800">
                        این نوبت فقط برای تحویل و بررسی اولیه است؛ قیمت و زمان پایان تعمیر پس از عیب‌یابی اعلام می‌شود.
                      </p>
                    </fieldset>
                  )}

                  {serviceType && device && (
                    <label className="block text-sm font-bold text-slate-700">
                      توضیحات {serviceType === "repair" && repairIssue === "other" ? "(برای گزینه سایر ضروری)" : "(اختیاری)"}
                      <textarea {...fieldProps("description")} onBlur={() => touchField("description")} value={description} onChange={(event) => setDescription(event.target.value)} rows={4} maxLength={1000} placeholder="اطلاعاتی که به پذیرش بهتر کمک می‌کند…" className="mt-2 w-full resize-none rounded-2xl border border-slate-200 px-4 py-3 font-normal outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-100" />
                      {renderFieldError("description")}
                    </label>
                  )}
                </div>
              )}

              {step === 2 && serviceType === "game_install" && (
                <div {...fieldProps("selectedGames")}>
                  <InstallationGamePicker key={`${device}:${installationType}`} device={device} installationType={installationType} showPrices={allowsCopyPricing} value={selectedGames} onChange={setSelectedGames} />
                  {renderFieldError("selectedGames")}
                </div>
              )}

              {step === 3 && (
                <div>
                  <h2 className="text-xl font-black text-slate-950">چگونه می‌خواهید خدمات بگیرید؟</h2>
                  <p className="mt-1 text-sm leading-7 text-slate-500">روش دریافت، زمان‌بندی و مراحل بعدی را مشخص می‌کند.</p>
                  <div {...fieldProps("fulfillment")} className="mt-5 grid gap-3 md:grid-cols-2">
                    <button type="button" aria-pressed={fulfillment === "in_store"} onClick={() => setFulfillment("in_store")} className={choiceClass(fulfillment === "in_store")}>
                      <MapPin className="h-7 w-7" />
                      <strong className="mt-3 block text-base">مراجعه حضوری</strong>
                      <span className="mt-2 block text-xs leading-6 text-slate-500">زمان مراجعه را رزرو کنید و دستگاه را حضوری به فروشگاه بیاورید.</span>
                    </button>
                    <button type="button" disabled={!courierSupported} aria-disabled={!courierSupported} aria-pressed={fulfillment === "courier"} onClick={() => setFulfillment("courier")} className={`${choiceClass(fulfillment === "courier")} ${!courierSupported ? "cursor-not-allowed opacity-65" : ""}`}>
                      <Truck className="h-7 w-7" />
                      <span className="mt-3 flex items-center justify-between gap-2">
                        <strong className="text-base">ارسال با پیک</strong>
                        {!courierSupported && <span className="rounded-full bg-slate-200 px-2 py-1 text-[11px] font-bold text-slate-600">فعلاً در دسترس نیست</span>}
                      </span>
                      <span className="mt-2 block text-xs leading-6 text-slate-500">پیک دستگاه را از آدرس شما دریافت می‌کند و پس از انجام کار بازمی‌گرداند.</span>
                    </button>
                  </div>
                  {renderFieldError("fulfillment")}
                  {courierSupported && (
                    <div className="mt-4">
                      <CourierTutorial />
                    </div>
                  )}
                  {!courierSupported && (
                    <p className="mt-4 rounded-2xl bg-amber-50 p-4 text-xs leading-6 text-amber-900">
                      در حال حاضر ارسال با پیک از سمت سامانه غیرفعال است.
                    </p>
                  )}
                </div>
              )}

              {step === 4 && (
                <div>
                  <h2 className="text-xl font-black text-slate-950">{fulfillment === "courier" ? "آدرس و زمان دریافت دستگاه" : "روز و ساعت مراجعه"}</h2>
                  <p className="mt-1 text-sm leading-7 text-slate-500">{fulfillment === "courier" ? "آدرس، روز و بازه دریافت پیک را انتخاب کنید." : "روز و ساعت آزاد را از ظرفیت واقعی فروشگاه انتخاب کنید."}</p>
                  {fulfillment === "courier" && (
                    <div {...fieldProps("addressId")} className="mt-5">
                      <h3 className="font-black text-slate-900">آدرس دریافت</h3>
                      {addressesLoading ? <div className="mt-3 h-24 animate-pulse rounded-2xl bg-slate-100" /> : addresses.length === 0 ? (
                        <div className="mt-3 rounded-2xl border border-dashed border-slate-300 p-5 text-sm text-slate-600"><p>برای استفاده از پیک ابتدا یک آدرس ثبت کنید.</p><button type="button" onClick={openAddressManagement} className="mt-3 inline-flex rounded-xl bg-[#001A6E] px-4 py-2 font-bold text-white">افزودن آدرس</button></div>
                      ) : (
                        <div className="mt-3 grid gap-2 sm:grid-cols-2">
                          {addresses.map((address) => {
                            const selected = selectedAddressId === address._id;
                            const eligible = selected && courierPreview?.eligible;
                            const rejected = selected && courierPreview && !courierPreview.eligible;
                            return <button key={address._id} type="button" onClick={() => setSelectedAddressId(address._id)} aria-pressed={selected} className={choiceClass(selected)}><strong className="block">{address.city}</strong><span className="mt-1 block text-xs leading-6 text-slate-500">{address.address}{address.plaque ? `، پلاک ${address.plaque}` : ""}</span><span className={`mt-2 inline-flex rounded-full px-2 py-1 text-[11px] font-bold ${eligible ? "bg-emerald-100 text-emerald-700" : rejected ? "bg-rose-100 text-rose-700" : "bg-slate-100 text-slate-600"}`}>{selected && courierPreviewLoading ? "در حال بررسی سرور…" : eligible ? "محدوده تأیید شد" : rejected ? "خارج از محدوده" : "انتخاب برای بررسی"}</span></button>;
                          })}
                        </div>
                      )}
                      {renderFieldError("addressId")}
                      {selectedAddress && courierPreviewLoading && <p aria-live="polite" className="mt-3 flex items-center gap-2 rounded-2xl bg-blue-50 p-4 text-sm text-blue-800"><Loader2 className="h-4 w-4 animate-spin" /> در حال بررسی محدوده و محاسبه هزینه توسط سرور…</p>}
                      {selectedAddress && courierPreviewError && <p role="alert" className="mt-3 rounded-2xl bg-rose-50 p-4 text-sm text-rose-700">{courierPreviewError}</p>}
                      {selectedAddress && courierPreview && !courierPreview.eligible && <p role="alert" className="mt-3 rounded-2xl bg-rose-50 p-4 text-sm text-rose-700">{courierPreview.reason === "COURIER_DISABLED" ? "سرویس پیک در حال حاضر غیرفعال است." : "این آدرس خارج از محدوده فعال پیک است. آدرس دیگری یا مراجعه حضوری را انتخاب کنید."}</p>}
                      {selectedAddress && courierPreview?.eligible && courierPreview.pricing && (
                        <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <strong>محدوده «{courierPreview.region?.title || courierPreview.region?.city}» تأیید شد</strong>
                            <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-black text-emerald-800">واجد شرایط پیک</span>
                          </div>
                          <dl className="mt-4 grid gap-2 border-t border-emerald-200 pt-3 sm:grid-cols-2">
                            <div className="flex items-center justify-between gap-3"><dt>هزینه رفت</dt><dd className="font-black">{toman(courierPreview.pricing.pickupShippingCost)}</dd></div>
                            <div className="flex items-center justify-between gap-3"><dt>هزینه برگشت</dt><dd className="font-black">{toman(courierPreview.pricing.returnShippingCost)}</dd></div>
                            <div className="flex items-center justify-between gap-3"><dt>جمع ارسال</dt><dd className="font-black">{toman(courierPreview.pricing.shippingBaseAmount)}</dd></div>
                            <div className="flex items-center justify-between gap-3"><dt>تخفیف ارسال</dt><dd className="font-black text-emerald-700">{discountToman(courierPreview.pricing.shippingDiscountAmount)}</dd></div>
                            <div className="flex items-center justify-between gap-3 border-t border-emerald-200 pt-2 sm:col-span-2"><dt className="font-black">هزینه نهایی پیک</dt><dd className="text-base font-black">{toman(courierPreview.pricing.shippingFinalAmount)}</dd></div>
                          </dl>
                        </div>
                      )}
                    </div>
                  )}
                  <div {...fieldProps("selectedDate")} className="mt-5 flex min-w-0 max-w-full gap-2 overflow-x-auto pb-2" role="list" aria-label="انتخاب روز">
                    {dates.map((item, index) => (
                      <button key={item.key} type="button" disabled={fulfillment === "courier" && index >= courierBookingDays} onClick={() => setSelectedDate(item.key)} aria-pressed={selectedDate === item.key} className={`min-w-28 rounded-2xl border px-3 py-3 text-center outline-none focus-visible:ring-4 focus-visible:ring-blue-200 disabled:cursor-not-allowed disabled:opacity-40 ${selectedDate === item.key ? "border-[#001A6E] bg-[#001A6E] text-white" : "border-slate-200 bg-white text-slate-700"}`}>
                        <span className="block text-xs">{persianDate(item.date, { weekday: "long" })}</span>
                        <strong className="mt-1 block text-sm">{persianDate(item.date, { month: "short", day: "numeric" })}</strong>
                      </button>
                    ))}
                  </div>
                  {renderFieldError("selectedDate")}
                  <div {...fieldProps("time")} className="mt-5 min-h-36">
                    {!selectedDate ? (
                      <div className="rounded-2xl border border-dashed border-slate-300 p-7 text-center text-sm text-slate-500">ابتدا روز را انتخاب کنید.</div>
                    ) : fulfillment === "courier" ? (
                      courierLoading ? <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> در حال دریافت ظرفیت پیک…</div> : courierError ? <div role="alert" className="rounded-2xl bg-rose-50 p-4 text-sm text-rose-700">{courierError}</div> : courierWindows.length === 0 ? <div className="rounded-2xl bg-slate-50 p-7 text-center text-sm text-slate-500">برای این روز بازه پیک فعالی وجود ندارد.</div> : <div className="grid gap-2 sm:grid-cols-2">{courierWindows.map((window) => <button key={`${window.start}-${window.end}`} type="button" disabled={!window.available} onClick={() => setSelectedCourierWindow(window)} aria-pressed={selectedCourierWindow?.start === window.start} className={`rounded-2xl border p-4 text-right disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 ${selectedCourierWindow?.start === window.start ? "border-[#001A6E] bg-blue-50 text-[#001A6E]" : "border-slate-200"}`}><strong className="block">دریافت دستگاه {fa(window.start)} تا {fa(window.end)}</strong>
                        {window.departureTime && <span className="mt-1 block text-sm font-bold">حرکت پیک ساعت {fa(window.departureTime)}</span>}
                        <span className="mt-1 block text-xs">{window.available ? `${fa(window.remaining)} ظرفیت باقی‌مانده`
                          : window.departurePassed ? "ساعت حرکت این بازه گذشته است" : "تکمیل ظرفیت"}</span></button>)}</div>
                    ) : slotsLoading ? (
                      <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> در حال دریافت ظرفیت واقعی…</div>
                    ) : slotsError ? (
                      <button type="button" onClick={() => setAvailabilityReload((value) => value + 1)} className="mx-auto flex items-center gap-2 rounded-xl bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700"><RefreshCw className="h-4 w-4" /> تلاش دوباره</button>
                    ) : slots.length === 0 ? (
                      <div className="rounded-2xl bg-slate-50 p-7 text-center text-sm text-slate-500">برای این روز ساعت آزادی وجود ندارد؛ روز دیگری را انتخاب کنید.</div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                        {slots.map((slot) => (
                          <button key={slot.startsAt} type="button" disabled={!slot.available} onClick={() => setSelectedSlot(slot)} aria-pressed={selectedSlot?.startsAt === slot.startsAt} className={`rounded-2xl border px-3 py-3 text-center outline-none focus-visible:ring-4 focus-visible:ring-blue-200 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 ${selectedSlot?.startsAt === slot.startsAt ? "border-[#001A6E] bg-blue-50 text-[#001A6E]" : "border-slate-200"}`}>
                            <strong className="block text-base">{fa(slot.time)}</strong>
                            <span className="mt-1 block text-[11px]">{slot.available ? `${fa(slot.remaining)} ظرفیت باقی‌مانده` : "تکمیل ظرفیت"}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {renderFieldError("time")}
                </div>
              )}

              {step === 5 && (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-black text-slate-950">خلاصه و ثبت درخواست</h2>
                    <p className="mt-1 text-sm text-slate-500">خلاصه سفارش را بررسی کنید و سپس درخواست را ثبت کنید.</p>
                  </div>
                  {serviceType === "game_install" && <InstallationGameSummary games={courierPreview?.selectedGames ?? selectedGames} showPrices={allowsCopyPricing} />}
                  <dl className="grid gap-3 rounded-2xl bg-slate-50 p-4 text-sm sm:grid-cols-2">
                    <div><dt className="text-slate-500">نام حساب کاربری</dt><dd className="mt-1 font-bold">{customerName || "کاربر"}</dd></div>
                    <div><dt className="text-slate-500">شماره موبایل حساب</dt><dd dir="ltr" className="mt-1 text-right font-bold">{phone || "هنگام ثبت از حساب شما دریافت می‌شود"}</dd></div>
                    <div><dt className="text-slate-500">خدمت و دستگاه</dt><dd className="mt-1 font-bold">{selectedService?.title} · {deviceLabels[device] || device}{installationType ? ` · ${installationType === "copy" ? "کپی‌خور" : "اکانتی / قانونی"}` : ""}</dd></div>
                    <div><dt className="text-slate-500">روش دریافت</dt><dd className="mt-1 font-bold">{fulfillment === "courier" ? "ارسال با پیک" : "مراجعه حضوری"}</dd></div>
                    <div><dt className="text-slate-500">روز و ساعت</dt><dd className="mt-1 font-bold">{selectedDate && persianDate(`${selectedDate}T12:00:00+03:30`, { weekday: "long", month: "long", day: "numeric" })} · {fulfillment === "courier" ? `${fa(selectedCourierWindow?.start || "")} تا ${fa(selectedCourierWindow?.end || "")}` : fa(selectedSlot?.time || "")}</dd></div>
                    <div><dt className="text-slate-500">آدرس</dt><dd className="mt-1 font-bold leading-7">{fulfillment === "courier" ? `${selectedAddress?.city || ""}، ${selectedAddress?.address || ""}${selectedAddress?.plaque ? `، پلاک ${selectedAddress.plaque}` : ""}` : storeAddress}</dd></div>
                    {fulfillment === "courier" && <div><dt className="text-slate-500">حرکت برنامه‌ریزی‌شدهٔ پیک</dt>
                      <dd className="mt-1 font-bold">{selectedCourierWindow?.departureTime ? `ساعت ${fa(selectedCourierWindow.departureTime)}` : "هنوز اعلام نشده"}</dd>
                    </div>}
                    {fulfillment === "courier" && courierPreview?.pricing && <div><dt className="text-slate-500">هزینه نهایی پیک</dt><dd className="mt-1 font-bold">{toman(courierPreview.pricing.shippingFinalAmount)}</dd></div>}
                    {courierPreview?.pricing?.serviceDiscountAmount ? <div><dt className="text-slate-500">تخفیف نصب</dt><dd className="mt-1 font-bold">{discountToman(courierPreview.pricing.serviceDiscountAmount)}</dd></div> : null}
                    {courierPreview?.pricing?.finalAmount != null && <div><dt className="text-slate-500">جمع سفارش با پیک</dt><dd className="mt-1 font-black">{toman(courierPreview.pricing.finalAmount)}</dd></div>}
                    {description && <div className="sm:col-span-2"><dt className="text-slate-500">توضیحات</dt><dd className="mt-1 whitespace-pre-wrap leading-7">{description}</dd></div>}
                  </dl>
                  {fulfillment === "in_store" && allowsCopyPricing && courierPreviewLoading && <p role="status" className="text-sm text-slate-600">در حال بررسی تخفیف نصب…</p>}
                  {fulfillment === "in_store" && allowsCopyPricing && courierPreviewError && <p role="alert" className="text-sm text-rose-700">{courierPreviewError}</p>}
                  {courierPreview?.copyGameReward && <div className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-900">
                    <p className="font-bold">تخفیف خودکار نصب · {fa(courierPreview.copyGameReward.freeCount)} بازی رایگان</p>
                    {courierPreview.copyGameReward.discount != null && <p className="mt-1">تخفیف برآوردی {toman(courierPreview.copyGameReward.discount)}</p>}
                    <p className="mt-1">{courierPreview.copyGameReward.discount == null
                      ? "برآورد مبلغ تخفیف به قیمت ثبت‌شدهٔ بازی‌ها نیاز دارد."
                      : "مبلغ نهایی هنگام تسویه مشخص می‌شود."}</p>
                  </div>}
                  <div>
                    <h3 className="flex items-center gap-2 font-black text-slate-900"><Sparkles className="h-5 w-5 text-amber-500" /> پاداش‌های قابل انتخاب</h3>
                    {usableRewards.length === 0 ? (
                      <p className="mt-3 rounded-2xl bg-slate-50 p-4 text-sm text-slate-500">برای این خدمت پاداش انتخابی ندارید.</p>
                    ) : (
                      <div className="mt-3 space-y-2">
                        <button type="button" onClick={() => setSelectedRewardId("")} className={`w-full ${choiceClass(!selectedRewardId)}`}>بدون استفاده از پاداش</button>
                        {usableRewards.map((reward) => {
                          const shipping = reward.snapshot.reward.type === "free_shipping";
                          return (
                            <button key={reward._id} type="button" onClick={() => setSelectedRewardId(reward._id)} className={`w-full ${choiceClass(selectedRewardId === reward._id)}`}>
                              <strong>{reward.snapshot.title}</strong>
                              <span className="mt-1 block text-xs text-slate-500">{rewardLabel(reward)}</span>
                              {shipping && <span className="mt-2 inline-flex rounded-full bg-amber-100 px-2 py-1 text-[11px] font-bold text-amber-800">مخصوص سفارش پیکی</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                      <p className="flex items-center gap-2 text-sm font-black text-[#001A6E]"><MapPin className="h-4 w-4" /> مراجعه حضوری</p>
                      <p className="mt-2 text-xs leading-6 text-slate-600">{storeAddress}</p>
                    </div>
                    <div className={`rounded-2xl border p-4 ${fulfillment === "courier" ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"}`}>
                      <p className="flex items-center gap-2 text-sm font-black text-slate-700"><Truck className="h-4 w-4" /> ارسال با پیک</p>
                      <span className={`mt-2 inline-flex rounded-full px-2 py-1 text-[11px] font-bold ${fulfillment === "courier" ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-600"}`}>{fulfillment === "courier" ? "انتخاب‌شده" : courierSupported ? "در دسترس" : "فعلاً غیرفعال"}</span>
                    </div>
                  </div>
                  {error && <div role="alert" className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm font-bold text-rose-700">{error}</div>}
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          <div className="mt-7 hidden items-center justify-between border-t border-slate-100 pt-5 lg:flex">
            <button type="button" disabled={step === 1} onClick={previousStep} className="inline-flex min-h-12 items-center gap-2 rounded-2xl border border-slate-200 px-5 font-bold text-slate-700 disabled:opacity-40"><ChevronRight className="h-4 w-4" /> قبل</button>
            {step < 5 ? (
              <button type="button" onClick={advanceStep} className="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-[#001A6E] px-7 font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-300">ادامه <ChevronLeft className="h-4 w-4" /></button>
            ) : (
              <button type="button" disabled={submitting || profileLoading} onClick={() => void submit()} className="inline-flex min-h-12 min-w-36 items-center justify-center gap-2 rounded-2xl bg-[#001A6E] px-7 font-bold text-white disabled:cursor-not-allowed disabled:bg-slate-300">{submitting ? <ButtonLoading label="در حال ثبت…" /> : <><ShieldCheck className="h-5 w-5" /> ثبت نوبت</>}</button>
            )}
          </div>
        </div>

        <aside className="min-w-0 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm xl:sticky xl:top-24">
          <h2 className="flex items-center gap-2 font-black text-slate-900"><PackageOpen className="h-5 w-5 text-[#001A6E]" /> خلاصه نوبت</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-slate-500">خدمت</dt><dd className="font-bold">{selectedService?.title || "انتخاب نشده"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-slate-500">دستگاه</dt><dd className="font-bold">{device ? deviceLabels[device] || device : "انتخاب نشده"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-slate-500">روش دریافت</dt><dd className="font-bold">{fulfillment === "in_store" ? "مراجعه حضوری" : fulfillment === "courier" ? "ارسال با پیک" : "انتخاب نشده"}</dd></div>
            {serviceType === "game_install" && <div className="flex justify-between gap-3"><dt className="text-slate-500">بازی‌ها</dt><dd className="text-left font-bold">{fa(selectedGames.length)} بازی · <span dir="ltr">{fa(installationSize(selectedGames).totalSizeGB)} GB</span></dd></div>}
            {allowsCopyPricing && selectedGames.length > 0 && <>
              <div className="flex justify-between gap-3"><dt className="text-slate-500">جمع قیمت بازی‌های قیمت‌دار</dt><dd className="text-left font-bold">{installationKnownGameTotal(selectedGames) == null ? "نامشخص" : `${formatPrice(installationKnownGameTotal(selectedGames)!)} تومان`}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-slate-500">هزینه نصب</dt><dd className="text-left font-bold">پس از بررسی</dd></div>
            </>}
            {fulfillment === "courier" && <div className="flex justify-between gap-3"><dt className="text-slate-500">آدرس</dt><dd className="max-w-44 text-left text-xs font-bold leading-6">{selectedAddress ? `${selectedAddress.city}، ${selectedAddress.address}` : "انتخاب نشده"}</dd></div>}
            <div className="flex justify-between gap-3"><dt className="text-slate-500">روز</dt><dd className="text-left font-bold">{selectedDate ? persianDate(`${selectedDate}T12:00:00+03:30`, { weekday: "long", month: "long", day: "numeric" }) : "انتخاب نشده"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-slate-500">ساعت</dt><dd className="font-bold">{fulfillment === "courier" && selectedCourierWindow ? `${fa(selectedCourierWindow.start)} تا ${fa(selectedCourierWindow.end)}` : selectedSlot ? fa(selectedSlot.time) : "انتخاب نشده"}</dd></div>
            {fulfillment === "courier" && selectedCourierWindow?.departureTime && <div className="flex justify-between gap-3">
              <dt className="text-slate-500">ساعت حرکت پیک</dt><dd className="font-bold">{fa(selectedCourierWindow.departureTime)}</dd>
            </div>}
            {fulfillment === "courier" && courierPreview?.region && <div className="flex justify-between gap-3"><dt className="text-slate-500">منطقه پیک</dt><dd className="text-left text-xs font-bold">{courierPreview.region.title || courierPreview.region.city}</dd></div>}
            {fulfillment === "courier" && courierPreview?.pricing && <>
              <div className="flex justify-between gap-3"><dt className="text-slate-500">هزینه رفت</dt><dd className="text-left text-xs font-bold">{toman(courierPreview.pricing.pickupShippingCost)}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-slate-500">هزینه برگشت</dt><dd className="text-left text-xs font-bold">{toman(courierPreview.pricing.returnShippingCost)}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-slate-500">تخفیف ارسال</dt><dd className="text-left text-xs font-bold text-emerald-700">{discountToman(courierPreview.pricing.shippingDiscountAmount)}</dd></div>
              <div className="flex justify-between gap-3 border-t border-slate-200 pt-3"><dt className="font-black text-slate-700">هزینه نهایی پیک</dt><dd className="text-left text-xs font-black text-[#001A6E]">{toman(courierPreview.pricing.shippingFinalAmount)}</dd></div>
              {courierPreview.pricing.finalAmount != null && <div className="flex justify-between gap-3"><dt className="font-black text-slate-700">جمع سفارش با پیک</dt><dd className="text-left font-black text-[#001A6E]">{toman(courierPreview.pricing.finalAmount)}</dd></div>}
            </>}
            {fulfillment === "courier" && !courierPreview?.pricing && <div className="flex justify-between gap-3"><dt className="text-slate-500">هزینه پیک</dt><dd className="text-left text-xs font-bold">{courierPreviewLoading ? "در حال دریافت از سرور…" : courierPreviewError ? "دریافت نشد" : "پس از انتخاب آدرس"}</dd></div>}
          </dl>
          <div className="mt-5 rounded-2xl bg-amber-50 p-4 text-xs leading-6 text-amber-900">
            <Clock3 className="mb-2 h-5 w-5" />
            {fulfillment === "courier" ? "پیش‌نمایش هزینه پیک از سرور دریافت می‌شود و هنگام ثبت دوباره اعتبارسنجی خواهد شد؛ هزینه خود خدمت پس از بررسی مشخص می‌شود." : "هزینه خدمت پس از بررسی مشخص می‌شود؛ مبلغ صفر به‌عنوان قیمت قطعی ثبت نمی‌شود."}
          </div>
          <div className="mt-3 rounded-2xl bg-slate-50 p-4 text-xs leading-6 text-slate-600">
            <CalendarDays className="mb-2 h-5 w-5 text-[#001A6E]" />
            نوبت تعمیرات، زمان تحویل و بررسی اولیه دستگاه است و وعده پایان تعمیر نیست.
          </div>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-[var(--mobile-nav-offset,0px)] z-40 border-t border-slate-200 bg-white/95 px-3 py-3 shadow-[0_-10px_30px_rgba(15,23,42,0.08)] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-screen-md items-center gap-2">
          <button type="button" disabled={step === 1} onClick={previousStep} aria-label="مرحله قبل" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-slate-200 text-slate-700 disabled:opacity-40"><ChevronRight className="h-5 w-5" /></button>
          {step < 5 ? (
            <button type="button" onClick={advanceStep} className="h-12 flex-1 rounded-2xl bg-[#001A6E] font-black text-white disabled:bg-slate-300">ادامه</button>
          ) : (
            <button type="button" disabled={submitting || profileLoading} onClick={() => void submit()} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-[#001A6E] font-black text-white disabled:bg-slate-300">{submitting ? <ButtonLoading label="در حال ثبت…" /> : "ثبت نوبت"}</button>
          )}
        </div>
      </div>
    </section>
  );
}
