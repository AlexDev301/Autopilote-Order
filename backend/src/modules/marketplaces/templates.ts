import { isIP } from "node:net";
import { z } from "zod";
import {
  formSchema,
  popupSchema,
  type StepInput,
} from "@/modules/templates/templates.schema";
import type { Prisma } from "@/generated/prisma/client";

const url = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value);
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.port &&
        !isIP(u.hostname) &&
        /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) &&
        !/\.(local|localhost|internal|lan|home|invalid)$/i.test(u.hostname)
      );
    } catch {
      return false;
    }
  }, "Укажите HTTPS-адрес публичного сайта");
const selector = z.string().trim().min(1).max(512);
const extra = z.string().trim().max(512).default("");
export const templateSchema = z
  .object({
    loginUrl: url,
    openSelector: extra,
    loginSelector: selector,
    nextSelector: extra,
    passwordSelector: selector,
    submitSelector: selector,
    successSelector: selector,
    balanceUrl: url,
    dismissSelector: extra,
    clicks: z.array(selector).max(8).default([]),
    waitMs: z.int().min(0).max(30000).default(3000),
    balanceSelector: selector,
  })
  .strict();
// Формат страниц и шагов общий с поставщиками. Здесь нет данных заказа и отправки.
export const scenario = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    forms: z.array(formSchema).min(1).max(30),
    popups: z.array(popupSchema).max(30).default([]),
  })
  .strict()
  .superRefine((dto, ctx) => {
    const problem = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    let hasBalance = false;
    function check(
      steps: StepInput[],
      path: (string | number)[],
      login: boolean,
    ) {
      steps.forEach((s, i) => {
        const here = [...path, i];
        if (
          ["UPLOAD", "VERIFY_CART", "FOR_EACH_ITEM"].includes(s.action) ||
          s.condition !== "ALWAYS" ||
          s.options?.when ||
          s.options?.failReason
        )
          problem(
            here,
            "Для кабинета используйте шаги без условий заказа. В IF укажите options.check.",
          );
        if (s.screenshot !== "NONE")
          problem(
            [...here, "screenshot"],
            "Для кабинетов снимки экрана отключены. Укажите NONE.",
          );
        if (
          s.valueSource &&
          (!login ||
            s.action !== "FILL" ||
            !["credentials.login", "credentials.password"].includes(
              s.valueSource,
            ) ||
            s.value !== undefined)
        )
          problem(
            [...here, "valueSource"],
            "Доступны credentials.login и credentials.password на шагах FILL страницы LOGIN без поля value.",
          );
        if (
          s.action === "READ" &&
          (s.fieldKey === "balance" || s.options?.var === "balance")
        )
          hasBalance = true;
        if (
          s.action === "READ" &&
          [s.fieldKey, s.options?.var].includes("balance") &&
          [s.fieldKey, s.options?.var].includes("bonusBalance")
        )
          problem(here, "Для денег и бонусов нужны два разных шага READ.");
        if (s.steps) check(s.steps, [...here, "steps"], login);
      });
    }
    dto.forms.forEach((f, i) => {
      const p = ["forms", i];
      if (!["LOGIN", "OTHER"].includes(f.pageType) || f.condition !== "ALWAYS")
        problem(
          p,
          "Для баланса используйте LOGIN или OTHER с условием ALWAYS.",
        );
      if (
        (i === 0 || f.pageType === "LOGIN" || f.urlPattern) &&
        (!url.safeParse(f.urlPattern).success ||
          f.urlPattern?.includes("{{") ||
          f.urlPattern?.includes("\\"))
      )
        problem(
          [...p, "urlPattern"],
          "Укажите полный HTTPS-адрес страницы без подстановок.",
        );
      check(f.steps, [...p, "steps"], f.pageType === "LOGIN");
    });
    dto.popups.forEach((pop, i) => {
      if (pop.pageTypes.some((t) => t !== "LOGIN" && t !== "OTHER"))
        problem(
          ["popups", i, "pageTypes"],
          "Укажите LOGIN, OTHER или пустой список для всех страниц.",
        );
    });
    if (!hasBalance)
      problem(
        ["forms"],
        "Добавьте шаг READ с fieldKey «balance» или options.var «balance».",
      );
  });
export const saveScenario = z
  .object({
    revision: z.int().positive(),
    template: scenario,
    login: z.string().trim().min(1).max(320).optional(),
    password: z.string().min(1).max(1024).optional(),
  })
  .strict();
type Scenario = z.infer<typeof scenario>;
export type Version = { version: number; at: string | null; dto: Scenario };
export function packed(versions: Version[]): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify({ format: "balance-v2", versions: versions.slice(0, 20) }),
  );
}
export function domains(dto: Scenario) {
  return [
    ...new Set(
      dto.forms
        .filter((f) => f.urlPattern)
        .map(
          (f) =>
            (f.pageType === "LOGIN" ? "login:" : "page:") +
            new URL(f.urlPattern!).origin,
        ),
    ),
  ]
    .sort()
    .join("|");
}
// Старые записи читаем без перезаписи. При первом сохранении версия 1 остаётся в истории.
export function loadVersions(input: Prisma.JsonValue): Version[] {
  if (
    input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    input.format === "balance-v2"
  )
    return input.versions as unknown as Version[];
  const t = templateSchema.parse(input);
  const click = (selector: string, name: string) => ({
    name,
    action: "CLICK",
    selector,
    timeoutMs: 12000,
  });
  const steps = [
    ...(t.openSelector ? [click(t.openSelector, "Открыть форму входа")] : []),
    {
      name: "Логин",
      action: "FILL",
      selector: t.loginSelector,
      valueSource: "credentials.login",
    },
    ...(t.nextSelector ? [click(t.nextSelector, "Далее")] : []),
    {
      name: "Пароль",
      action: "FILL",
      selector: t.passwordSelector,
      valueSource: "credentials.password",
    },
    click(t.submitSelector, "Войти"),
    {
      name: "Дождаться входа",
      action: "WAIT_FOR",
      selector: t.successSelector,
      timeoutMs: 12000,
    },
  ];
  const read = [
    ...t.clicks.map((sel, i) => click(sel, "Переход " + (i + 1))),
    {
      name: "Баланс",
      action: "READ",
      fieldKey: "balance",
      selector: t.balanceSelector,
      timeoutMs: 12000,
    },
  ];
  const dto = scenario.parse({
    name: "Проверка баланса",
    forms: [
      { name: "Вход", pageType: "LOGIN", urlPattern: t.loginUrl, steps },
      {
        name: "Баланс",
        pageType: "OTHER",
        urlPattern: t.balanceUrl,
        steps: read.map((s, i) => (i ? s : { ...s, waitBeforeMs: t.waitMs })),
      },
    ],
    popups: t.dismissSelector
      ? [
          {
            name: "Закрыть окно",
            selector: t.dismissSelector,
            closeSelector: t.dismissSelector,
            pageTypes: ["OTHER"],
            appearTimeoutMs: t.waitMs,
          },
        ]
      : [],
  });
  return [{ version: 1, at: null, dto }];
}

export function hasBonusRead(dto?: Scenario): boolean {
  const includesBonus = (s: StepInput): boolean =>
    (s.action === "READ" &&
      (s.fieldKey === "bonusBalance" || s.options?.var === "bonusBalance")) ||
    !!s.steps?.some(includesBonus);
  return !!dto?.forms.some((f) => f.steps.some(includesBonus));
}
