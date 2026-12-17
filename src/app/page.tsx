import { Journey } from "@/components/journey";
import { Badge, Card } from "@/components/ui";

/*
 * الصفحة الرئيسية (م8): هوية قصيرة، وبعدها رحلة الكتابة نفسها
 * (دخول/تسجيل + طلب + بث حي + نسختين)، وأنواع الكتابة تحتها.
 */

const FORMATS = [
  { name: "أغنية", hint: "كوبليه وكورس يعلّقوا" },
  { name: "راب", hint: "فلو وقوافي على قدّك" },
  { name: "هوك فيديو", hint: "أول 3 ثواني تخطف" },
  { name: "كابشن", hint: "سطر يوقف التمرير" },
  { name: "سكريبت", hint: "مشهد قصير بحوار حي" },
  { name: "إعلان", hint: "بيع من غير ما يبان بيع" },
  { name: "تهنئة", hint: "كلام من القلب لحد يهمك" },
  { name: "شعر", hint: "صور وإيقاع على مزاجك" },
];

export default function HomePage() {
  return (
    <div className="page">
      <section className="hero hero-compact">
        <Badge tone="mock">وضع تجريبي</Badge>
        <h1 className="hero-title">اكتب بلهجتك… وخلي الكلام شبهك</h1>
        <p className="hero-lead">
          «كلام» محرك كتابة إبداعي عربي بيفهم السياق واللهجات: أغاني وراب وهوكس
          وكابشن وسكريبتات وإعلانات وتهنئات وشعر — نسختين مختلفتين من كل طلب.
        </p>
      </section>

      <div className="reading">
        <Journey />
      </div>

      <section aria-labelledby="formats-title">
        <h2 id="formats-title">أنواع الكتابة</h2>
        <div className="format-grid">
          {FORMATS.map((format) => (
            <Card key={format.name} className="format-card">
              <span className="format-card-name">{format.name}</span>
              <span className="small muted">{format.hint}</span>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
