// جهات نشرت على صفحة التوظيف إيميل استقبال السيرة. كل رسالة تُرسل لوحدها وفيها الملف كما أُرفق.
const EMPLOYERS = [
  { sector: "خاصة", name: "الشافي الطبية", email: "career@alshafi.sa" },
  { sector: "خاصة", name: "شرف دي جي", email: "recruitment@sharafdg.com" },
  { sector: "خاصة", name: "الزامل للتشغيل والصيانة", email: "jobs@zamil-om.com" },
  { sector: "خاصة", name: "بترون السعودية", email: "careers@petronsaudi.com" },
  { sector: "خاصة", name: "JIT-Ex", email: "careers@jitex.sa" },
  { sector: "خاصة", name: "JGB", email: "jobs@jgbinternational.com" },
  { sector: "خاصة", name: "شعاع كابيتال", email: "recruitment@shuaa.com" },
  { sector: "خاصة", name: "مُلكية للاستثمار", email: "hr@mulkia.com.sa" },
  { sector: "خاصة", name: "ميفك كابيتال", email: "jobs@mefic.com.sa" },
  { sector: "خاصة", name: "كابيتال الوطنية", email: "career@nationalcapital.com.sa" },
  { sector: "حكومية", name: "مجلس شؤون الجامعات", email: "jobs@cua.gov.sa" },
  { sector: "حكومية", name: "صندوق الشهداء والمصابين والأسرى والمفقودين", email: "jobs@ffm.gov.sa" },
  { sector: "حكومية", name: "المؤسسة العامة للتدريب التقني والمهني", email: "mf-jobs@tvtc.gov.sa" },
  { sector: "حكومية", name: "الهيئة السعودية للبحر الأحمر", email: "ta@redsea.gov.sa" },
  { sector: "شبه حكومية", name: "الاتحاد السعودي للتنس", email: "recruitments@tennissaudi.sa" },
  { sector: "خاصة", name: "أرابيان فال", email: "cv@arabianfal.com" },
  { sector: "خاصة", name: "صيدليات الدواء", email: "cv@aldawaa.com.sa" },
  { sector: "خاصة", name: "روابي القابضة", email: "recruitment@rawabiholding.com" },
  { sector: "خاصة", name: "دناتا", email: "careers@dnata.com" },
  { sector: "خاصة", name: "العيسائي للسيارات", email: "hr@alesayi-motors.com" },
  { sector: "خاصة", name: "سراكو", email: "recruitment@sraco.com.sa" },
  { sector: "خاصة", name: "سدكو", email: "career@sidco.com.sa" },
  { sector: "خاصة", name: "باتوك", email: "recruitment@batook.com" },
  { sector: "خاصة", name: "شاورمر", email: "career@shawarmer.com" },
  { sector: "خاصة", name: "بن أجينه", email: "jobs@binajinah.com" },
  { sector: "خاصة", name: "مجموعة الحبيب", email: "talent.acquisition@drsulaimanalhabib.com" },
  { sector: "شبه حكومية", name: "جونز هوبكنز أرامكو", email: "careers@jhah.com" },
  { sector: "خاصة", name: "المواساة", email: "career@mouwasat.com" },
  { sector: "خاصة", name: "مستشفى دله", email: "careers@dallah-hospital.com" },
  { sector: "خاصة", name: "إيس العربية", email: "careers.acearabia@acegroup.com" },
  { sector: "خاصة", name: "شاكر", email: "hr@shaker.com.sa" },
  { sector: "خاصة", name: "السريع", email: "hr@al-sorayai.com" },
  { sector: "خاصة", name: "الأهلية", email: "jobs@alahlia.com.sa" },
  { sector: "خاصة", name: "الدريس", email: "hrd@aldrees.com" },
  { sector: "خاصة", name: "ATMC", email: "hr@atmc.com.sa" },
];

function employers() {
  return EMPLOYERS.map((item) => ({
    sector: item.sector,
    name: item.name,
    email: item.email.trim().toLowerCase(),
  }));
}

module.exports = { employers };
