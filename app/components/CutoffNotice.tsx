"use client";

import { useEffect, useState } from "react";
import { formatBusinessDateTime, getDeliveryDayForCutoff, ORDERS_OPEN } from "../order-config";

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

  if (!ORDERS_OPEN) {
    return <p className="footerCutoff">Order window currently paused</p>;
  }

  return <p className="footerCutoff">{closed ? `Orders closed ${formatBusinessDateTime(cutoff)}` : `Next order cutoff ${formatBusinessDateTime(cutoff)}`} · cook + delivery {getDeliveryDayForCutoff(cutoff)}</p>;
}
