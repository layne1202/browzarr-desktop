"use client";

import React, { useState } from 'react';
import LocalZarr from './LocalZarr';
import LocalFile from './LocalFile';
import { Switcher } from '@/components/widgets/Switcher';
import { useT } from '@/lib/i18n';

type Props = {
  setShowLocal?: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenDescription: () => void;
  isSafari: boolean;
};

const LocalContent = ({
  setShowLocal,
  onOpenDescription,
  isSafari,
}: Props) => {
  const { t } = useT();
  const [useNC, setUseNC] = useState(false);

  return (
    <div className="mt-2">
      <Switcher
        leftText='Zarr'
        rightText='NC/TIFF'
        state={!useNC}
        onClick={() => setUseNC(x => !x)}
      />
      {useNC ? (
        <LocalFile setOpenVariables={onOpenDescription} />
      ) : isSafari ? (
        <div className="p-3 rounded-md border border-yellow-600 text-tiny">
          {t.safariLocalWarn}
        </div>
      ) : (
        <LocalZarr
          setShowLocal={setShowLocal ?? (() => {})}
          setOpenVariables={onOpenDescription}
        />
      )}
    </div>
  );
};

export default LocalContent;