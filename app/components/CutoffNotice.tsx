"use client";

import { useEffect, useState } from "react";
import { formatBusinessDateTime, getDeliveryDayForCutoff } from "../order-config";

type CutoffNoticeProps = {
  initialCutoffIso: string;
};

export default function CutoffNotice({ initialCutoffIso }: CutoffNoticeProps) {
  const [cutoff] = useState(() => new Date(initialCutoffIso));
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    const update = () => {
      setClosed(Date.now() >= cutoff.getTime());
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [cutoff]);

  return <p className="footerCutoff">{closed ? `Orders closed ${formatBusinessDateTime(cutoff)}` : `Next order cutoff ${formatBusinessDateTime(cutoff)}`} · cook + delivery {getDeliveryDayForCutoff(cutoff)}</p>;
}
