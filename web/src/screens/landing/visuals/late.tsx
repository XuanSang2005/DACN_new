import { Box, C, Chip, Frame, Label, Line, Pop, Rise } from './kit';

// Steps 7–9: a patch merges two components into a new revision, the model is drawn by PlantUML,
// and a person accepts the revision.

export function RestructureVisual() {
  return (
    <Frame label="A patch merges two components into revision 1; revision 0 is kept">
      <Rise><Label x={40} y={44} size={11}>REV 0</Label></Rise>
      <Rise delay={100}><Box x={40} y={60} w={180} h={90} title="Bicycles" /></Rise>
      <Rise delay={200}><Box x={40} y={200} w={180} h={90} title="Mileage" /></Rise>
      <Line d="M130,200 L130,154" delay={500} dashed />
      <Rise delay={600}><Label x={140} y={182}>TOO NARROW</Label></Rise>
      <Line d="M236,175 L392,175" delay={900} tone="accent" width={2} />
      <Pop delay={1100}><Chip x={262} y={140} text="patch · merge" tone="accent" w={112} /></Pop>
      <Rise delay={1200}><Label x={410} y={84} size={11} tone={C.accent}>REV 1</Label></Rise>
      <Pop delay={1400}>
        <Box x={410} y={100} w={200} h={150} title="Bicycle & mileage" tone="accent" />
        <Chip x={424} y={140} text="store bicycle" w={172} tone="soft" />
        <Chip x={424} y={172} text="enter odometer" w={172} tone="soft" />
        <Chip x={424} y={204} text="derive mileage" w={172} tone="soft" />
      </Pop>
      <Rise delay={1800}><Label x={40} y={336}>REV 0 IS KEPT · NOTHING IS OVERWRITTEN</Label></Rise>
    </Frame>
  );
}

const CODE = ['@startuml', 'component "Track library" as T', 'component "Activity gallery" as G', '[Daily Fratze] <<external>>', 'G --> T', 'G --> [Daily Fratze]', '@enduml'];

export function DiagramVisual() {
  return (
    <Frame label="The model is written as PlantUML and rendered to an SVG diagram, in code with no LLM">
      <Rise><rect x={24} y={30} width={290} height={300} rx={2} fill={C.ink} /><Label x={40} y={52} tone={C.halo}>MODEL.PUML</Label></Rise>
      {CODE.map((line, i) => (
        <Rise key={line} delay={150 + i * 110}>
          <text x={40} y={86 + i * 32} fontSize={11.5} fill={line.startsWith('@') ? C.halo : C.sheet} className="font-mono">{line}</text>
        </Rise>
      ))}
      <Line d="M322,180 L364,180" delay={1000} tone="accent" width={2} />
      <Rise delay={1100}><Label x={322} y={168} tone={C.accent} size={9}>SVG</Label></Rise>
      <Rise delay={1200}><Box x={380} y={36} w={230} h={62} title="Track library" /></Rise>
      <Rise delay={1350}><Box x={380} y={150} w={230} h={62} title="Activity gallery" /></Rise>
      <Rise delay={1500}><Box x={380} y={264} w={230} h={62} title="Daily Fratze" kind="external" /></Rise>
      <Line d="M495,150 L495,102" delay={1700} />
      <Line d="M495,212 L495,260" delay={1850} />
    </Frame>
  );
}

export function ReviewVisual() {
  return (
    <Frame label="A person accepts revision 1; every revision stays on record">
      <Rise>
        <Box x={40} y={30} w={360} h={300} kind="card" />
        <rect x={40} y={30} width={360} height={28} fill={C.ink} />
        <Label x={56} y={48} tone={C.sheet}>REV 1 · COMPONENT DIAGRAM</Label>
        <Box x={70} y={86} w={130} h={50} title="Tracks" />
        <Box x={240} y={86} w={130} h={50} title="Gallery" />
        <Box x={70} y={196} w={130} h={50} title="Bikes" />
        <Box x={240} y={196} w={130} h={50} title="Fratze" kind="external" />
        <path d="M240,111 L204,111" stroke={C.ink} strokeWidth={1.4} markerEnd="url(#vis-ink)" />
        <path d="M305,136 L305,192" stroke={C.ink} strokeWidth={1.4} markerEnd="url(#vis-ink)" />
      </Rise>
      <Rise delay={300}>
        <rect x={430} y={110} width={176} height={44} rx={2} fill={C.accent} />
        <text x={518} y={137} fontSize={14} fontWeight={600} fill={C.sheet} textAnchor="middle">Accept rev 1</text>
        <rect x={430} y={166} width={176} height={44} rx={2} fill={C.sheet} stroke={C.ink} strokeWidth={1.5} />
        <text x={518} y={193} fontSize={14} fontWeight={600} fill={C.ink} textAnchor="middle">Edit the model</text>
      </Rise>
      <Pop delay={1000}><rect x={425} y={105} width={186} height={54} rx={3} fill="none" stroke={C.halo} strokeWidth={4} /></Pop>
      <Pop delay={1300}>
        <g transform="rotate(-8 220 280)">
          <rect x={120} y={258} width={200} height={42} rx={3} fill={C.sheet} stroke={C.accent} strokeWidth={3} />
          <text x={220} y={285} fontSize={17} fontWeight={700} fill={C.accent} textAnchor="middle" letterSpacing="2">ACCEPTED</text>
        </g>
      </Pop>
      <Rise delay={1600}>
        <Chip x={430} y={250} text="rev 0" />
        <Chip x={496} y={250} text="rev 1 ✓" tone="accent" />
        <Label x={430} y={298}>EVERY REVISION KEPT</Label>
      </Rise>
    </Frame>
  );
}
