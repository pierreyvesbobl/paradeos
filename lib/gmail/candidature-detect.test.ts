import { describe, expect, it } from "vitest";
import {
  firstNameFromSender,
  isOwnOrAutomatedSender,
  looksLikeCandidatureMessage,
} from "./candidature-detect";

function message(overrides: Partial<Parameters<typeof looksLikeCandidatureMessage>[0]>) {
  return { subject: null, fromEmail: "someone@gmail.com", labelNames: [], ...overrides };
}

describe("looksLikeCandidatureMessage", () => {
  it.each([
    "Candidature spontanée — Product Builder no-code / automatisation IA",
    "Re: Candidature – Alternance en développement web & automatisation",
    "Demande d'opportunités de stage de fin d'études (SFE) chez Automato",
    "Stage de fin d'études, IA appliquée, décembre 2026",
    "Recherche d'alternance en data",
    "Mon CV pour votre agence",
    "Internship application - AI engineer",
    "Job application: automation specialist",
  ])("détecte le sujet « %s »", (subject) => {
    expect(looksLikeCandidatureMessage(message({ subject }))).toBe(true);
  });

  it.each([
    "Renfort en sous-traitance Make / n8n / Airtable pour Automato — ZAFYMIND",
    "Freelance IA à Lyon — renfort sur vos missions",
    "Proposition de collaboration",
    "Proposition de partenariat technique",
    "Développeur n8n disponible pour de nouvelles missions",
    "Je vous propose mes services en automatisation",
    "Mise à disposition de développeurs Make",
    "Partnership proposal - dedicated developers for your agency",
    "Sous-traitance en marque blanche",
  ])("détecte l'offre de prestation « %s »", (subject) => {
    expect(looksLikeCandidatureMessage(message({ subject }))).toBe(true);
  });

  it.each([
    "Plus de clients pour Automato ?",
    "Netlinking : 10 backlinks DR50+ pour automato.tech",
    "Une idée pour automato.tech",
    "Question rapide",
    "15 minutes d'échange cette semaine ?",
    "Automato.tech x Lemlist",
    "Démo gratuite de notre CRM pour agences",
    "Référencez votre agence dans le top 10 des agences IA",
    "Génération de rendez-vous qualifiés B2B",
  ])("détecte le démarchage commercial « %s »", (subject) => {
    expect(looksLikeCandidatureMessage(message({ subject }))).toBe(true);
  });

  it.each([
    "Bonjour Pierre-Yves, je me permets de vous contacter car nous aidons les agences à",
    "Hello, I came across your website and noticed",
    "Bonjour, j&#39;ai vu votre site et nous accompagnons les agences dans leur croissance",
  ])("détecte le démarchage par le début du mail « %s »", (snippet) => {
    expect(looksLikeCandidatureMessage(message({ subject: "Bonjour", snippet }))).toBe(true);
  });

  it("ignore un début de mail de prospect", () => {
    expect(
      looksLikeCandidatureMessage(
        message({
          subject: "Automatiser nos devis",
          snippet:
            "Bonjour, nous sommes une menuiserie de 25 personnes et nous aimerions automatiser",
        }),
      ),
    ).toBe(false);
  });

  it.each([
    "Demande devis formation",
    "Stage de formation Make du 12 mars",
    "Poste de travail coworking",
    "Re: Suite à la présentation d'Automato",
    "Votre facture d'hébergement",
    "Point projet + prochaines étapes",
    "Re: 20 Minutes - Échange autour d'une collaboration en production vidéo IA",
    "Partenariat Automato x Radio Paname : point d'étape",
    "Mission de novembre : compte rendu",
  ])("ignore le sujet « %s »", (subject) => {
    expect(looksLikeCandidatureMessage(message({ subject }))).toBe(false);
  });

  it("détecte via le libellé Gmail de recrutement", () => {
    expect(
      looksLikeCandidatureMessage(message({ subject: "Bonjour", labelNames: ["En cours/RH"] })),
    ).toBe(true);
    expect(
      looksLikeCandidatureMessage(
        message({ subject: "Bonjour", labelNames: ["Paradeos/Projets/RH Tool"] }),
      ),
    ).toBe(false);
  });

  it("ne répond jamais à nos propres boîtes ni aux automates", () => {
    expect(
      looksLikeCandidatureMessage(
        message({ subject: "Candidature", fromEmail: "pierreyves@automato.tech" }),
      ),
    ).toBe(false);
    expect(
      looksLikeCandidatureMessage(
        message({ subject: "Candidature", fromEmail: "noreply@jobboard.com" }),
      ),
    ).toBe(false);
    expect(looksLikeCandidatureMessage(message({ subject: "Candidature", fromEmail: null }))).toBe(
      false,
    );
  });
});

describe("isOwnOrAutomatedSender", () => {
  it.each(["hello@automato.tech", "benoit@bobl.fr", "no-reply@linkedin.com", "notifications@x.io"])(
    "exclut %s",
    (email) => {
      expect(isOwnOrAutomatedSender(email)).toBe(true);
    },
  );
  it("garde un candidat ordinaire", () => {
    expect(isOwnOrAutomatedSender("candice20.dupuis@gmail.com")).toBe(false);
  });
});

describe("firstNameFromSender", () => {
  it.each([
    ["Candice DUPUIS", "Candice"],
    ["DUPUIS Candice", "Candice"],
    ["florian honoré", "Florian"],
    ["mohamed", "Mohamed"],
  ])("« %s » → %s", (name, expected) => {
    expect(firstNameFromSender(name)).toBe(expected);
  });
  it("renvoie null sans nom exploitable", () => {
    expect(firstNameFromSender(null)).toBeNull();
    expect(firstNameFromSender("candice20.dupuis@gmail.com")).toBeNull();
    expect(firstNameFromSender("")).toBeNull();
  });
});
