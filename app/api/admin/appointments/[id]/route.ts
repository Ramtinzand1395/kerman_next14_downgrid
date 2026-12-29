import mongoose, { type ClientSession } from "mongoose";
import {
  findStoreCustomer, storeCustomerSnapshot, storeSmsName, toStoreCustomer,
} from "@/lib/store-customer-account";
import GameList from "@/model/GameList";
import {
  catalogPlatformAliases, gameKey, installationCatalog, installationGameTotal, installationPlatforms,
  installationSize, INSTALLATION_GAME_FIELDS, isCopyCourierInstallation, isCopyInstallation,
  resolveInstallationGames, type GameCatalogDocument, type InstallationGame,
} from "@/lib/appointments/games";
import { websiteOrderDetails } from "@/lib/appointments/store-order-details";
import { buildPrintPayload } from "@/lib/print/store-order-payload";
import { ensureStoreOrderPrintJob } from "@/lib/print/queue";
import Appointment from "@/model/Appointment";
import { generateStoreOrderDeliveryCode } from "@/model/StoreOrder";
import { accountMutationIsSameOrigin } from "@/lib/account-email";
import AppointmentReservation from "@/model/AppointmentReservation";
import VisitReward from "@/model/VisitReward";
import { requireAppointmentOperator, ok, fail } from "@/lib/loyalty/api";
import { appointmentAdminUpdateSchema } from "@/validations/appointment.validation";
import {
  canAdminTransition,
  canCourierTransition,
  computeAppointmentPricing,
  AppointmentStatus,
  CourierStatus,
} from "@/lib/appointments/policy";
import { rescheduleAppointment } from "@/lib/appointments/service";
import {
  issueVisitRewards,
  redeemVisitReward,
  releaseVisitReward,
  copyGameDiscount,
} from "@/lib/appointments/rewards.service";
import { courierStatusAfterService, serviceAmountFinalized, servicePaymentSettled } from "@/lib/appointments/courier-policy";
import { notifyAdmins, notifyUser } from "@/lib/notifications/service";
import { sendStoreOrderReceiptSms, sendStoreOrderStatusSms } from "@/lib/sms/store-order";
import { smsAppointmentPaymentReady } from "@/lib/sms/order-patterns";
import { deliverBusinessSms, type BusinessSmsState } from "@/lib/sms/business";

const labels: Record<string, string> = {
  pending: "در انتظار تأیید",
  confirmed: "تأییدشده",
  completed: "انجام‌شده",
  cancelled: "لغوشده",
  no_show: "عدم مراجعه",
  rejected: "ردشده",
};

const courierLabels: Record<string, string> = {
  pending: "در انتظار",
  scheduled: "برنامه‌ریزی‌شده",
  assigned: "حرکت از فروشگاه به سمت مشتری",
  picked_up: "تحویل دستگاه به پیک",
  at_store: "تحویل دستگاه به مغازه",
  return_ready: "تکمیل خدمات و آماده ارسال",
  returning: "حرکت به سمت مشتری پس از خدمات",
  delivered: "تحویل به مشتری",
  cancelled: "لغوشده",
};

const courierMessages: Record<string, string> = {
  assigned: "پیک برای دریافت دستگاه از فروشگاه به سمت شما حرکت کرد.",
  pending: "خدمت شما برای بررسی مجدد بازگشایی شد و ارسال دستگاه منتظر تکمیل خدمت است.",
  picked_up: "دستگاه شما توسط پیک تحویل گرفته شد.",
  at_store: "دستگاه شما به فروشگاه تحویل داده شد.",
  return_ready: "خدمات دستگاه شما پایان یافت و مبلغ نهایی تأیید شد.",
  returning: "پیک پس از پایان خدمات با دستگاه شما به سمت آدرس شما حرکت کرد.",
  delivered: "دستگاه با موفقیت توسط پیک تحویل داده شد.",
  cancelled: "درخواست پیک لغو شد.",
};

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAppointmentOperator();
  if ("error" in auth) return auth.error;
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return fail("شناسه نامعتبر است", 422);
  const item = await Appointment.findById(id)
    .populate("user", "username mobile")
    .populate("selectedReward")
    .lean();
  return item ? ok(item) : fail("نوبت پیدا نشد", 404);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!accountMutationIsSameOrigin(req)) return fail("درخواست نامعتبر است.", 403);
  const auth = await requireAppointmentOperator();
  if ("error" in auth) return auth.error;
  const { id } = await params;
  if (!mongoose.isValidObjectId(id)) return fail("شناسه نامعتبر است", 422);
  const parsed = appointmentAdminUpdateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.issues[0]?.message || "درخواست نامعتبر است", 422);
  let current = await Appointment.findById(id);
  if (!current) return fail("نوبت پیدا نشد", 404);

  const {
    selectedGames, registerStoreOrder, expectedUpdatedAt,
    storeOrderCustomerId, storeOrderDescription, deliverStoreOrder, finalizeService,
  } = parsed.data;
  const isCourier = current.fulfillment === "courier";
  if (expectedUpdatedAt && current.updatedAt?.toISOString() !== expectedUpdatedAt
    && !(deliverStoreOrder && current.storeOrderDeliveredAt)) {
    return fail("این سفارش تغییر کرده است؛ اطلاعات را دوباره دریافت کنید.", 409);
  }
  const editingOrder = Boolean(selectedGames || registerStoreOrder);
  const legacyFinalization = isCourier && parsed.data.status === "completed" && !parsed.data.courierStatus;
  const finalizingCourier = Boolean(finalizeService || legacyFinalization);
  if (finalizeService && (!isCourier || parsed.data.status)) return fail("درخواست تأیید مبلغ نهایی نامعتبر است.", 422);
  if (parsed.data.courierStatus || finalizingCourier) {
    const allowed = parsed.data.courierStatus
      ? ["courierStatus", "expectedUpdatedAt", "note"]
      : ["finalizeService", "status", "baseAmount", "expectedUpdatedAt", "note"];
    if (Object.keys(parsed.data).some((key) => !allowed.includes(key))) return fail("هر مرحله باید جداگانه ثبت شود.", 422);
  }
  if ((storeOrderCustomerId || storeOrderDescription !== undefined) && !registerStoreOrder) {
    return fail("تغییر اطلاعات فرم فقط هنگام ثبت سفارش مجاز است.", 422);
  }
  const storeSms = {
    entityType: "Appointment" as const, id: String(current._id), mobile: current.phone,
    lastName: current.storeOrderCustomerSnapshot?.lastName || current.customerName,
    sex: current.storeOrderCustomerSnapshot?.sex, consoleType: current.device, deliveryCode: current.storeOrderDeliveryCode ?? current.trackingCode,
  };
  if (deliverStoreOrder) {
    if (isCourier || current.status !== "completed" || !current.storeOrderRegisteredAt ||
        Object.keys(parsed.data).some((key) => !["deliverStoreOrder", "expectedUpdatedAt"].includes(key))) {
      return fail("این سفارش برای تحویل حضوری آماده نیست.", 409);
    }
    if (current.storeOrderDeliveredAt) return ok(current);
    const amount = current.pricing?.finalAmount;
    if (!current.pricing?.known || !Number.isSafeInteger(amount) || amount < 0) {
      return fail("ابتدا مبلغ نهایی خدمت را ثبت کنید.", 409);
    }
    if (["pending", "initiating"].includes(current.payment?.status)) {
      return fail("ابتدا وضعیت پرداخت آنلاین قبلی را مشخص کنید.", 409);
    }
    const alreadyPaid = current.payment?.status === "paid";
    const paymentStatus = alreadyPaid ? "paid" : { $in: [null, "unpaid", "failed"] };
    const now = new Date();
    const delivered = await Appointment.findOneAndUpdate(
      { _id: current._id, status: "completed", updatedAt: current.updatedAt, storeOrderDeliveredAt: null,
        "payment.status": paymentStatus },
      { $set: { storeOrderDeliveredAt: now, ...(alreadyPaid ? {} : {
        payment: { status: "paid", method: "in_store", amount, paidAt: now },
      }) } },
      { returnDocument: "after" },
    );
    if (!delivered) return fail("سفارش هم‌زمان تغییر کرده است.", 409);
    await notifyUser({
      userId: current.user,
      title: "دستگاه تحویل داده شد",
      message: `تحویل حضوری دستگاه سفارش ${current.trackingCode} ثبت شد.`,
      type: "REQUEST_STATUS_CHANGED",
      category: "request",
      entityType: "Appointment",
      entityId: current._id,
      link: `/my-profile/services#appointment-${current._id}`,
      senderType: "admin",
      senderId: auth.userId,
      eventKey: `APPOINTMENT_STORE_DELIVERED:${current._id}`,
    }).catch((error) => console.error("[appointments] store delivery notification failed", error));
    const sms = await sendStoreOrderStatusSms(storeSms, "DELIVERED", now);
    return ok({ ...delivered.toObject(), storeOrderSmsStatus: sms.state });
  }
  if (editingOrder && (
    !["pending", "confirmed"].includes(current.status) ||
    (registerStoreOrder && (current.status !== "confirmed" || (isCourier && current.courier?.status !== "at_store"))) ||
    (selectedGames && current.serviceType !== "game_install") ||
    parsed.data.status || parsed.data.courierStatus || parsed.data.startsAt ||
    parsed.data.pickupDate || parsed.data.pickupWindow
  )) {
    return fail("در این مرحله امکان ویرایش یا ثبت سفارش وجود ندارد.", 409);
  }

  // Reschedule independently so a rejected status change cannot move the booking.
  if (parsed.data.startsAt || parsed.data.pickupDate || parsed.data.pickupWindow) {
    if ((!parsed.data.startsAt && (!parsed.data.pickupDate || !parsed.data.pickupWindow)) ||
        Object.keys(parsed.data).some((key) => !["startsAt", "pickupDate", "pickupWindow", "expectedUpdatedAt", "note"].includes(key))) {
      return fail("تغییر زمان را جداگانه و با اطلاعات کامل ثبت کنید.", 422);
    }
    const moved = await rescheduleAppointment(
      String(current.user),
      id,
      parsed.data.startsAt
        ? parsed.data.startsAt
        : {
            pickupDate: parsed.data.pickupDate!,
            pickupWindow: parsed.data.pickupWindow!,
          },
      auth.userId,
    );
    if ("error" in moved && moved.error) return fail(moved.error, moved.status);
    current = await Appointment.findById(id);
    if (!current) return fail("نوبت پیدا نشد", 404);
  }

  const delivering = isCourier && parsed.data.courierStatus === "delivered";
  const nextStatus = delivering && current.status !== "completed" ? "completed" : finalizingCourier ? undefined : parsed.data.status;
  const previouslyFinalized = serviceAmountFinalized(current);
  if (finalizingCourier) {
    if (previouslyFinalized) return ok(current);
    if (current.status !== "confirmed" || current.courier?.status !== "at_store" || !current.storeOrderRegisteredAt) {
      return fail("ابتدا دریافت دستگاه و ثبت سفارش دستی را انجام دهید.", 409);
    }
  }
  if (isCourier && parsed.data.courierStatus === "cancelled") return fail("لغو پیک از طریق لغو درخواست ثبت می‌شود.", 422);
  if (isCourier && nextStatus && ["cancelled", "rejected", "no_show"].includes(nextStatus) &&
      !["pending", "scheduled"].includes(current.courier?.status || "pending")) {
    return fail("پس از اعزام پیک امکان لغو از این مرحله وجود ندارد.", 409);
  }
  if (isCourier && previouslyFinalized && !delivering && current.status !== "completed" &&
      (editingOrder || parsed.data.baseAmount !== undefined || nextStatus || parsed.data.startsAt || parsed.data.pickupDate)) {
    return fail("مبلغ نهایی تأیید شده است و سفارش قابل بازگشایی نیست.", 409);
  }
  if (parsed.data.courierStatus && parsed.data.courierStatus === current.courier?.status) return ok(current);
  if (!isCourier && nextStatus === "completed" && current.status === "completed") return ok(current);
  if ((editingOrder || parsed.data.baseAmount !== undefined || nextStatus === "confirmed") &&
      ["initiating", "pending", "paid"].includes(current.payment?.status)) {
    return fail("درخواست در حال پرداخت یا پرداخت‌شده است؛ تغییر مبلغ و بازگشایی مجاز نیست.", 409);
  }
  if (nextStatus && !canAdminTransition(current.status as AppointmentStatus, nextStatus)) {
    return fail("این انتقال وضعیت نوبت مجاز نیست.", 409);
  }

  const effectiveServiceStatus = nextStatus || current.status;
  const correctingCompletion = current.status === "completed" && nextStatus === "confirmed";
  const automaticCourierStatus = current.courier
    ? correctingCompletion && current.courier.status === "return_ready" ? "at_store"
      : courierStatusAfterService(current.courier.status as CourierStatus, effectiveServiceStatus)
    : undefined;
  const nextCourierStatus = (finalizingCourier ? "return_ready" : parsed.data.courierStatus) ||
    (automaticCourierStatus !== current.courier?.status ? automaticCourierStatus : undefined);
  if (parsed.data.courierStatus && ["cancelled", "rejected", "no_show"].includes(effectiveServiceStatus) &&
      parsed.data.courierStatus !== automaticCourierStatus) {
    return fail("برای خدمت لغوشده یا ردشده نمی‌توان ارسال جدید ثبت کرد.", 409);
  }
  if (nextStatus === "confirmed" && current.status === "completed" &&
      ["returning", "delivered"].includes(current.courier?.status)) {
    return fail("پس از تحویل دستگاه به پیک، بازگشایی خدمت مجاز نیست.", 409);
  }
  if (nextCourierStatus) {
    if (current.fulfillment !== "courier" || !current.courier) {
      return fail("این نوبت فاقد پیک است و نمی‌توان وضعیت پیک را تغییر داد.", 422);
    }
    const currentCourierStatus = courierStatusAfterService((current.courier.status || "pending") as CourierStatus, current.status);
    if (parsed.data.courierStatus && !canCourierTransition(currentCourierStatus, nextCourierStatus as CourierStatus)) {
      return fail("این انتقال وضعیت پیک مجاز نیست.", 409);
    }
    if (
      ["returning", "delivered"].includes(nextCourierStatus) &&
      (!previouslyFinalized || !servicePaymentSettled(current))
    ) {
      return fail("ارسال برگشت و تحویل فقط پس از تأیید مبلغ و تسویه مجاز است.", 409);
    }
  }

  if ((nextCourierStatus === "scheduled" || nextCourierStatus === "assigned") &&
      (effectiveServiceStatus !== "confirmed" || !current.pricing?.known)) {
    return fail("ابتدا درخواست را تأیید و مبلغ اولیه خدمت را ثبت کنید.", 409);
  }
  if (!isCourier && nextStatus === "completed" && !current.storeOrderRegisteredAt) {
    return fail("ابتدا دریافت دستگاه و ثبت سفارش دستی را انجام دهید.", 409);
  }
  if (parsed.data.baseAmount !== undefined && current.status === "completed" && nextStatus !== "confirmed") {
    return fail("برای تغییر مبلغ، ابتدا سفارش را بازگشایی کنید.", 409);
  }

  if (correctingCompletion && current.storeOrderDeliveredAt) {
    return fail("سفارش تحویل داده شده است.", 409);
  }
  if (correctingCompletion) {
    const issuedRewards = await VisitReward.find({ sourceAppointment: current._id })
      .select("status")
      .lean();
    if (issuedRewards.some((reward) => reward.status === "redeemed" || reward.status === "reserved")) {
      return fail(
        "اصلاح انجام خدمت ممکن نیست؛ یکی از پاداش‌های صادرشده مصرف یا برای نوبت دیگری رزرو شده است.",
        409,
      );
    }
    await VisitReward.updateMany(
      { sourceAppointment: current._id, status: { $in: ["available", "expired"] } },
      { $set: { status: "revoked" } },
    );
    if (current.selectedReward) {
      await VisitReward.updateOne(
        { _id: current.selectedReward, user: current.user, status: "redeemed", reservedFor: current._id },
        { $set: { status: "reserved", redeemedAt: null } },
      );
    }
  }

  const finalizingAmount = finalizingCourier || (!isCourier && nextStatus === "completed");
  if (finalizingAmount && parsed.data.baseAmount === undefined) {
    return fail("برای ثبت انجام خدمت، مبلغ نهایی بررسی‌شده را وارد کنید.", 422);
  }

  const set: Record<string, unknown> = {};
  const selectedStoreUser = storeOrderCustomerId ? await findStoreCustomer(storeOrderCustomerId) : null;
  if (storeOrderCustomerId && (!selectedStoreUser || String(selectedStoreUser._id) !== String(current.user))) {
    return fail("مشتری انتخاب‌شده با مالک این درخواست مطابقت ندارد.", 422);
  }
  const storeCustomer = selectedStoreUser ? toStoreCustomer(selectedStoreUser) : null;
  if (storeCustomer && !current.storeOrderRegisteredAt) {
    set.storeOrderCustomerSnapshot = {
      ...storeCustomerSnapshot(storeCustomer),
      mobile: current.phone,
    };
  }
  if (storeOrderDescription !== undefined) set.description = storeOrderDescription;
  let gamesChanged = false;
  let catalogGameTotal: number | null | undefined;
  const catalogPricedOrder = isCopyCourierInstallation(current);
  if (selectedGames) {
    const platforms = installationPlatforms(current.device, current.installationType);
    const docs = await GameList.find({ platform: { $in: catalogPlatformAliases(platforms) } })
      .select(INSTALLATION_GAME_FIELDS).lean() as GameCatalogDocument[];
    const previous = (current.selectedGames || []) as InstallationGame[];
    const catalog = installationCatalog(docs, platforms, isCopyInstallation(current));
    const byKey = new Map(catalog.map((game) => [gameKey(game), game]));
    for (const game of previous) {
      if (!platforms.includes(game.platform)) continue;
      const key = gameKey(game);
      byKey.set(key, game);
    }
    try {
      const games = resolveInstallationGames(selectedGames, [...byKey.values()]);
      gamesChanged = games.length !== previous.length || games.some((game, index) =>
        !previous[index] || gameKey(game) !== gameKey(previous[index]),
      );
      const pricesChanged = catalogPricedOrder && games.some((game, index) =>
        (game.price ?? null) !== (previous[index]?.price ?? null),
      );
      if (gamesChanged || pricesChanged) {
        set.selectedGames = games;
        set.totalSizeGB = installationSize(games).totalSizeGB;
      }
      if (catalogPricedOrder) {
        const total = installationGameTotal(games);
        if (gamesChanged || pricesChanged || (!current.pricing?.known && total !== null)) catalogGameTotal = total;
      }
    } catch (error) {
      return fail((error as Error).message, 422);
    }
  }

  if (registerStoreOrder && parsed.data.baseAmount === undefined &&
      (catalogGameTotal === null || (catalogGameTotal === undefined && !current.pricing?.known))) {
    return fail("مبلغ خدمت را وارد کنید.", 422);
  }

  if (registerStoreOrder && !current.storeOrderRegisteredAt) {
    set.storeOrderRegisteredAt = new Date();
  }

  const needsDeliveryCode = !current.storeOrderDeliveryCode &&
    (Boolean(set.storeOrderRegisteredAt) || finalizingCourier || (!isCourier && nextStatus === "completed"));
  if (needsDeliveryCode) {
    await Appointment.init();
    set.storeOrderDeliveryCode = await generateStoreOrderDeliveryCode();
  }

  // Handle courier status transition timestamps
  if (nextCourierStatus && current.courier) {
    set["courier.status"] = nextCourierStatus;
    if (nextCourierStatus === "pending") set["courier.returnReadyAt"] = null;
    const now = new Date();
    if (nextCourierStatus === "picked_up" && !current.courier.pickupAt) set["courier.pickupAt"] = now;
    if (nextCourierStatus === "at_store" && !current.courier.arrivedAtStoreAt) {
      set["courier.arrivedAtStoreAt"] = now;
    }
    if (nextCourierStatus === "return_ready" && !current.courier.returnReadyAt) {
      set["courier.returnReadyAt"] = now;
    }
    if (nextCourierStatus === "returning" && !current.courier.returnStartedAt) {
      set["courier.returnStartedAt"] = now;
    }
    if (nextCourierStatus === "delivered" && !current.courier.deliveredAt) {
      set["courier.deliveredAt"] = now;
    }
  }

  if (nextStatus && nextStatus !== current.status) {
    set.status = nextStatus;
    if (nextStatus === "completed") {
      set.completedAt = new Date();
      set.rewardProcessingState = "pending";
    }
    if (correctingCompletion) {
      set.completedAt = null;
      set.visitCountedAt = null;
      set.rewardProcessingState = null;
    }
  }

  const update: Record<string, unknown> = { $set: set };
  const historyEntries: Array<Record<string, unknown>> = [];

  if (nextStatus && nextStatus !== current.status) {
    historyEntries.push({
      from: current.status,
      to: nextStatus,
      actorType: "admin",
      actor: auth.userId,
      note: parsed.data.note ?? "",
      at: new Date(),
    });
  }

  if (nextCourierStatus && nextCourierStatus !== current.courier?.status) {
    historyEntries.push({
      from: current.courier?.status || "pending",
      to: nextCourierStatus,
      actorType: "admin",
      actor: auth.userId,
      note: `تغییر وضعیت پیک: ${courierLabels[nextCourierStatus]}`,
      at: new Date(),
    });
  }

  if (gamesChanged || set.storeOrderRegisteredAt || finalizingCourier) {
    historyEntries.push({
      from: current.status,
      to: current.status,
      actorType: "admin",
      actor: auth.userId,
      note: [
        gamesChanged ? "فهرست بازی‌ها ویرایش شد" : "",
        set.storeOrderRegisteredAt ? "سفارش در ثبت دستی ثبت شد" : "",
        finalizingCourier ? "انجام خدمت و مبلغ نهایی تأیید شد" : "",
      ].filter(Boolean).join(" · "),
      at: new Date(),
    });
  }

  if (historyEntries.length > 0) {
    update.$push = {
      history: { $each: historyEntries },
    };
  }

  const updateFilter: Record<string, unknown> = { _id: current._id, status: current.status };
  updateFilter["payment.status"] = !current.payment?.status || current.payment.status === "unpaid" ? { $in: ["unpaid", null] } : current.payment.status;
  if (current.courier) {
    updateFilter["courier.status"] = !current.courier.status || current.courier.status === "pending"
      ? { $in: ["pending", null] } : current.courier.status;
  }
  if (current.updatedAt) updateFilter.updatedAt = current.updatedAt;
  if (set.storeOrderRegisteredAt) updateFilter.storeOrderRegisteredAt = null;
  if (!Object.keys(set).length && parsed.data.baseAmount === undefined && catalogGameTotal === undefined) return ok(current);

  const persist = async (dbSession?: ClientSession) => {
    const hasCatalogQuote = catalogGameTotal !== undefined &&
      (catalogGameTotal !== null || parsed.data.baseAmount === undefined);
    const serviceQuote = hasCatalogQuote ? catalogGameTotal : parsed.data.baseAmount;
    const gameDiscount = serviceQuote == null ? 0 : Math.min(serviceQuote, await copyGameDiscount({
      device: current.device, serviceType: current.serviceType, installationType: current.installationType,
      selectedGames: (set.selectedGames ?? current.selectedGames) as InstallationGame[],
    }, dbSession));
    if (catalogPricedOrder && !finalizingAmount && serviceQuote !== undefined) {
      const reward = current.selectedReward
        ? await VisitReward.findOne({ _id: current.selectedReward, reservedFor: current._id, status: "reserved" })
          .select("snapshot.reward").lean()
        : null;
      const price = computeAppointmentPricing({
        fulfillment: "courier",
        serviceType: "game_install",
        serviceBaseAmount: serviceQuote,
        gameDiscount,
        shippingBaseAmount: current.pricing?.shippingBaseAmount ?? current.courier?.totalShippingCost,
        reward: (reward?.snapshot as { reward?: Parameters<typeof computeAppointmentPricing>[0]["reward"] } | undefined)?.reward,
        deliveryCity: current.courier?.addressSnapshot?.city,
      });
      set.pricing = price;
      set["courier.freeShippingDiscount"] = price.shippingDiscountAmount;
      set["courier.finalShippingCost"] = price.shippingFinalAmount;
    } else if (parsed.data.baseAmount !== undefined) {
      const serviceBaseAmount = Math.round(parsed.data.baseAmount);
      const shippingBaseAmount =
        current.pricing?.shippingBaseAmount ?? (current.courier?.totalShippingCost || 0);
      const deliveryCity = current.courier?.addressSnapshot?.city || "";

      const applied = finalizingAmount ? await redeemVisitReward(
        {
          _id: current._id,
          user: current.user,
          serviceType: current.serviceType,
          fulfillment: current.fulfillment,
          selectedReward: current.selectedReward,
        },
        serviceBaseAmount - gameDiscount,
        shippingBaseAmount,
        deliveryCity,
        dbSession,
      ) : { discount: 0, shippingDiscount: current.pricing?.shippingDiscountAmount || 0 };

      const serviceDiscount = gameDiscount + applied.discount;
      const shippingDiscount = applied.shippingDiscount;
      const serviceFinalAmount = Math.max(0, serviceBaseAmount - serviceDiscount);
      const shippingFinalAmount = Math.max(0, shippingBaseAmount - shippingDiscount);
      const totalDiscountAmount = serviceDiscount + shippingDiscount;
      const finalAmount = serviceFinalAmount + shippingFinalAmount;

      set.pricing = {
        known: true,
        serviceBaseAmount,
        serviceDiscountAmount: serviceDiscount,
        serviceFinalAmount,
        shippingBaseAmount,
        shippingDiscountAmount: shippingDiscount,
        shippingFinalAmount,
        totalDiscountAmount,
        finalAmount,
        baseAmount: serviceBaseAmount,
        discountAmount: totalDiscountAmount,
      };

      if (current.courier) {
        set["courier.freeShippingDiscount"] = shippingDiscount;
        set["courier.finalShippingCost"] = shippingFinalAmount;
      }
    }

    return Appointment.findOneAndUpdate(
      updateFilter,
      update,
      { returnDocument: "after", runValidators: true, session: dbSession },
    );
  };

  const conflict = new Error("Appointment changed");
  const saveAppointment = async () => finalizingAmount && current.selectedReward
    ? await mongoose.connection.transaction(async (session) => {
        const result = await persist(session);
        if (!result) throw conflict;
        return result;
      }).catch((error) => {
        if (error === conflict) return null;
        throw error;
      })
    : await persist();
  let updated;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      updated = await saveAppointment();
      break;
    } catch (error) {
      const duplicate = error as { code?: number; keyPattern?: Record<string, number> };
      if (!needsDeliveryCode || duplicate.code !== 11000 || !duplicate.keyPattern?.storeOrderDeliveryCode) throw error;
      if (attempt === 2) return fail("کد تحویل در دسترس نبود؛ دوباره تلاش کنید.", 409);
      set.storeOrderDeliveryCode = await generateStoreOrderDeliveryCode();
    }
  }
  if (!updated) return fail("وضعیت نوبت هم‌زمان تغییر کرده است.", 409);

  let printStatus: "queued" | "failed" | undefined;
  if (set.storeOrderRegisteredAt) {
    try {
      const customer = updated.storeOrderCustomerSnapshot;
      const receipt = buildPrintPayload({
        ...websiteOrderDetails(updated),
        price: updated.pricing.finalAmount,
        createdAt: updated.storeOrderRegisteredAt,
      }, customer?.name || customer?.lastName ? customer : {
        name: updated.customerName, mobile: updated.phone, description: customer?.description,
      }, "Asia/Tehran");
      await ensureStoreOrderPrintJob(String(updated._id), receipt, auth.userId);
      printStatus = "queued";
    } catch (error) {
      console.error("[appointments] could not queue registration receipt", error);
      printStatus = "failed";
    }
  }

  let storeOrderSmsStatus: BusinessSmsState | undefined;
  if (set.storeOrderRegisteredAt) {
    const receiptSms = await sendStoreOrderReceiptSms({
      entityType: "Appointment",
      id: String(current._id),
      mobile: current.phone,
      lastName: storeCustomer ? storeSmsName(storeCustomer) : current.customerName,
      sex: storeCustomer?.sex,
      consoleType: current.device,
      registeredAt: updated.storeOrderRegisteredAt,
    });
    storeOrderSmsStatus = receiptSms.state;
  }
  let gamesNotificationStatus: "sent" | "failed" | undefined;
  if (gamesChanged) {
    gamesNotificationStatus = await notifyUser({
      userId: current.user,
      title: "بازی‌های سفارش شما به‌روزرسانی شد",
      message: `فهرست بازی‌های درخواست ${current.trackingCode} تغییر کرد. برای مشاهده بازی‌ها و مبلغ سفارش، جزئیات درخواست را باز کنید.`,
      type: "REQUEST_STATUS_CHANGED",
      category: "request",
      entityType: "Appointment",
      entityId: current._id,
      link: `/my-profile/services#appointment-${current._id}`,
      senderType: "admin",
      senderId: auth.userId,
      eventKey: `APPOINTMENT_GAMES:${current._id}:${new Date(updated.updatedAt).toISOString()}`,
    }).then(() => "sent" as const).catch(() => "failed" as const);
  }

  if (nextStatus && ["cancelled", "rejected", "no_show"].includes(nextStatus)) {
    await Promise.all([
      AppointmentReservation.updateOne(
        { appointment: current._id, releasedAt: null },
        { $set: { releasedAt: new Date() } },
      ),
      releaseVisitReward(String(current._id)),
    ]);
  }

  if (nextStatus === "completed") {
    await issueVisitRewards(String(current._id)).catch((error) => {
      console.error("[appointments] visit reward issuance failed", error);
    });
  }

  if (nextCourierStatus && nextCourierStatus !== current.courier?.status) {
    await notifyAdmins({
      title: "وضعیت پیک تغییر کرد",
      message: `پیک درخواست ${current.trackingCode}: ${courierLabels[nextCourierStatus]}`,
      type: "REQUEST_STATUS_CHANGED",
      category: "request",
      entityType: "Appointment",
      entityId: current._id,
      link: `/dashboard/appointments?tab=courier&appointment=${current._id}`,
      senderType: "admin",
      senderId: auth.userId,
      eventKey: `ADMIN_COURIER_STATUS:${current._id}:${nextCourierStatus}`,
    }).catch((error) => console.error("[appointments] admin courier notification failed", error));
  }

  if (!isCourier && nextStatus === "completed") {
    storeOrderSmsStatus = (await sendStoreOrderStatusSms({
      ...storeSms, deliveryCode: updated.storeOrderDeliveryCode ?? storeSms.deliveryCode,
    }, "READY")).state;
  }

  // User notifications
  if (nextStatus && nextStatus !== current.status) {
    await notifyUser({
      userId: current.user,
      title: "وضعیت نوبت تغییر کرد",
      message: nextStatus === "completed" && !isCourier
        ? `خدمات درخواست ${current.trackingCode} پایان یافت. مبلغ نهایی: ${updated.pricing.finalAmount.toLocaleString("fa-IR")} تومان. دستگاه آمادهٔ تحویل حضوری است. کد تحویل ${updated.storeOrderDeliveryCode ?? current.trackingCode}`
        : `وضعیت نوبت ${current.trackingCode} به «${labels[nextStatus]}» تغییر کرد.`,
      type: "REQUEST_STATUS_CHANGED",
      category: "request",
      entityType: "Appointment",
      entityId: current._id,
      link: `/my-profile/services#appointment-${current._id}`,
      senderType: "admin",
      senderId: auth.userId,
      eventKey: `APPOINTMENT_STATUS:${current._id}:${nextStatus}`,
    }).catch(() => {});
  }

  if (nextCourierStatus && nextCourierStatus !== current.courier?.status) {
    const msg = courierMessages[nextCourierStatus] || `وضعیت پیک نوبت شما: ${courierLabels[nextCourierStatus]}`;
    await notifyUser({
      userId: current.user,
      title: "وضعیت پیک تغییر کرد",
      message: `${msg} (کد: ${current.trackingCode})`,
      type: "REQUEST_STATUS_CHANGED",
      category: "request",
      entityType: "Appointment",
      entityId: current._id,
      link: `/my-profile/services#appointment-${current._id}`,
      senderType: "admin",
      senderId: auth.userId,
      eventKey: `COURIER_STATUS:${current._id}:${nextCourierStatus}`,
    }).catch(() => {});

    if (nextCourierStatus === "scheduled" || nextCourierStatus === "returning" || nextCourierStatus === "delivered") {
      const bodyIdByStatus = {
        scheduled: 636132,
        returning: Number(process.env.APPOINTMENT_SMS_HANDED_TO_COURIER_BODY_ID) || undefined,
        delivered: Number(process.env.APPOINTMENT_SMS_DELIVERED_BODY_ID) || undefined,
      };
      await deliverBusinessSms({
        eventKey: `APPOINTMENT_COURIER:${current._id}:${nextCourierStatus}`,
        eventType: `APPOINTMENT_COURIER_${nextCourierStatus.toUpperCase()}`,
        entityType: "Appointment",
        entityId: current._id.toString(),
        bodyId: bodyIdByStatus[nextCourierStatus],
        to: current.phone,
        args: nextCourierStatus === "scheduled"
          ? [updated.customerName?.trim() || current.customerName?.trim() || "مشتری"]
          : [updated.storeOrderDeliveryCode ?? current.trackingCode],
      }).catch(() => null);
    }
  }

  if (finalizingCourier && Number(updated.pricing.finalAmount) > 0) {
    await notifyUser({
      userId: current.user, title: "مبلغ نهایی خدمت تأیید شد",
      message: `خدمات درخواست ${current.trackingCode} پایان یافت. مبلغ نهایی: ${updated.pricing.finalAmount.toLocaleString("fa-IR")} تومان.`,
      type: "REQUEST_STATUS_CHANGED", category: "request", entityType: "Appointment", entityId: current._id,
      link: `/my-profile/services#appointment-${current._id}`, senderType: "admin", senderId: auth.userId,
      eventKey: `APPOINTMENT_PAYMENT_READY:${current._id}`,
    }).catch(() => {});
    storeOrderSmsStatus = await smsAppointmentPaymentReady(updated)
      .then((sms) => sms.state)
      .catch((error) => {
        console.error("[appointments] payment-ready SMS failed", error);
        return "failed" as const;
      });
  }

  return ok(printStatus || gamesNotificationStatus || storeOrderSmsStatus
    ? { ...updated.toObject(), printStatus, gamesNotificationStatus, storeOrderSmsStatus }
    : updated);
}
