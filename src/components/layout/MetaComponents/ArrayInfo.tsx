import React from 'react'
import { useT } from '@/lib/i18n'

type ArrayInfoProps = {
  dataShape: number[];
  chunkShape: number[] | undefined;
};

const header = "py-1.5 font-medium text-[var(--text-paragraph)]"
const dataStyle = "py-1.5 font-mono"

export const ArrayInfo = ({ dataShape, chunkShape }: ArrayInfoProps) => {
  const { t } = useT();
  const isChunked = chunkShape !== undefined &&
    dataShape.some((val, idx) => val !== chunkShape.at(idx));

  const chunkCount = chunkShape?.map((c, idx) => Math.ceil(dataShape[idx] / c));

  const fmt = (arr: number[]) => `[${arr.join(', ')}]`;

  return (
    <table className="w-full text-xs text-center border-collapse">
      <thead>
        <tr className="border-b border-gray-200">
          <th className={header}>{t.dataShape}</th>
          <th className={header}>{t.chunkShape}</th>
          <th className={header}>{t.chunkCount}</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td className={dataStyle}>{fmt(dataShape)}</td>
          <td className={dataStyle} colSpan={isChunked ? 1 : 2}>
            {isChunked ? fmt(chunkShape!) : t.notChunked}
          </td>
          {isChunked && (
            <td className={dataStyle}>{fmt(chunkCount!)}</td>
          )}
        </tr>
      </tbody>
    </table>
  );
};


