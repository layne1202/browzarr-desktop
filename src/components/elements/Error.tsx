import React from 'react'
import '../layout/css/Error.css'
import { useErrorStore } from '@/stores/ErrorStore'
import { errorList } from './errorList'
import { useShallow } from 'zustand/shallow'
import { Button } from '@/components/ui'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { translateError, useT } from '@/lib/i18n';

export const Error = () => {
    const { t } = useT();
    const {error, customError, setError, setCustomError} = useErrorStore(useShallow(s => s))
    const translated = error ? translateError(error, t) : null;
    const fallback = error ? errorList[error as keyof typeof errorList] : null;
  return (
    <>
    {error && <Dialog open={true} onOpenChange={e=>setError(null)}>
        <DialogContent aria-describedby='Error Message' >
            <DialogTitle className="text-center text-lg font-semibold">
                {t.errorPrefix}{translated?.title ?? fallback?.title ?? error}
            </DialogTitle>
            <div className='error-message'>
                {translated?.description ?? fallback?.description ?? ''}
                {customError &&
                <div className='bg-red-50 p-2 mt-2 rounded-md border-solid border-1'>
                    {customError}
                </div>
                }
            </div>
            <div className='flex justify-center mt-[10px]'>
                <Button
                variant='pink'
                    className='cursor-pointer hover:scale-[1.1]'
                    onClick={e=>{setError(null); setCustomError(null)}}
                >
                {t.okay}
                </Button>
            </div>
      </DialogContent>
    </Dialog>}
    </>
  )
}
