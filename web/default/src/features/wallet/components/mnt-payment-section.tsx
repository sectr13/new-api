import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, Loader2, CheckCircle2, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { cn } from '@/lib/utils'
import { requestMntPay, getMntOrderStatus } from '../api'
import type { TopupInfo } from '../types'

interface MntPaymentSectionProps {
  topupInfo: TopupInfo | null
  onSuccess?: () => void
}

type PaymentState = 'idle' | 'loading' | 'waiting' | 'success' | 'failed'

const POLL_INTERVAL_MS = 3000
const POLL_TIMEOUT_MS = 2 * 60 * 1000 // 2 minutes

export function MntPaymentSection({
  topupInfo,
  onSuccess,
}: MntPaymentSectionProps) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<number | null>(null)
  const [payState, setPayState] = useState<PaymentState>('idle')
  const [payUrl, setPayUrl] = useState<string>('')
  const [orderNo, setOrderNo] = useState<string>('')

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pollStartRef = useRef<number>(0)

  const presets = topupInfo?.mnt_presets ?? [10000, 50000, 100000, 500000]
  const usdRate = topupInfo?.mnt_usd_rate ?? 3400

  // Stop polling on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    }
  }, [])

  if (!topupInfo?.enable_mnt_topup) return null

  function formatMnt(amount: number) {
    return amount.toLocaleString()
  }

  function formatUsd(amount: number) {
    return (amount / usdRate).toFixed(2)
  }

  function startPolling(no: string) {
    pollStartRef.current = Date.now()

    const poll = async () => {
      if (Date.now() - pollStartRef.current > POLL_TIMEOUT_MS) {
        setPayState('failed')
        toast.error(t('Recharge Failed'))
        return
      }

      try {
        const res = await getMntOrderStatus(no)
        if (res?.data?.status === 'success') {
          setPayState('success')
          toast.success(t('Payment Successful'))
          onSuccess?.()
          return
        }
        if (
          res?.data?.status === 'failed' ||
          res?.data?.status === 'cancelled'
        ) {
          setPayState('failed')
          toast.error(t('Recharge Failed'))
          return
        }
      } catch {
        // swallow poll errors — keep trying
      }

      pollTimerRef.current = setTimeout(poll, POLL_INTERVAL_MS)
    }

    pollTimerRef.current = setTimeout(poll, POLL_INTERVAL_MS)
  }

  async function handlePay() {
    if (selected === null) return

    if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    setPayState('loading')
    setPayUrl('')
    setOrderNo('')

    try {
      const res = await requestMntPay({ amount_mnt: selected })
      if (!res?.success || !res?.data) {
        toast.error(res?.message ?? t('Recharge Failed'))
        setPayState('failed')
        return
      }

      setOrderNo(res.data.order_no)
      setPayUrl(res.data.pay_url)
      setPayState('waiting')
      startPolling(res.data.order_no)
    } catch {
      toast.error(t('Recharge Failed'))
      setPayState('failed')
    }
  }

  function handleReset() {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current)
    setPayState('idle')
    setSelected(null)
    setPayUrl('')
    setOrderNo('')
  }

  const isProcessing =
    payState === 'loading' || payState === 'waiting'

  return (
    <TitledCard title={t('Recharge with MNT')}>
      <div className='space-y-4'>
        {/* Amount selector */}
        <div>
          <p className='mb-2 text-sm text-muted-foreground'>{t('Select Amount')}</p>
          <div className='grid grid-cols-2 gap-2 sm:grid-cols-4'>
            {presets.map((amount) => (
              <button
                key={amount}
                disabled={isProcessing || payState === 'success'}
                onClick={() => setSelected(amount)}
                className={cn(
                  'rounded-lg border px-3 py-3 text-left transition-colors',
                  'hover:border-primary hover:bg-accent',
                  selected === amount
                    ? 'border-primary bg-accent'
                    : 'border-border bg-background',
                  (isProcessing || payState === 'success') &&
                    'pointer-events-none opacity-50'
                )}
              >
                <div className='text-base font-semibold'>
                  {formatMnt(amount)} {t('MNT')}
                </div>
                <div className='text-xs text-muted-foreground'>
                  {t('≈ {{amount}} USD', { amount: formatUsd(amount) })}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Action area */}
        {payState === 'idle' || payState === 'failed' ? (
          <div className='flex flex-col gap-2'>
            {payState === 'failed' && (
              <div className='flex items-center gap-2 text-sm text-destructive'>
                <XCircle className='h-4 w-4' />
                {t('Recharge Failed')}
              </div>
            )}
            <Button
              disabled={selected === null}
              onClick={handlePay}
              className='w-full sm:w-auto'
            >
              {t('Pay Now')}
            </Button>
          </div>
        ) : payState === 'loading' ? (
          <div className='flex items-center gap-2 text-sm text-muted-foreground'>
            <Loader2 className='h-4 w-4 animate-spin' />
            {t('Pay Now')}...
          </div>
        ) : payState === 'waiting' ? (
          <div className='space-y-2'>
            <div className='flex items-center gap-2 text-sm text-muted-foreground'>
              <Loader2 className='h-4 w-4 animate-spin' />
              {t('Waiting for Payment')}
            </div>
            {payUrl && (
              <a
                href={payUrl}
                target='_blank'
                rel='noopener noreferrer'
                className='inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline'
              >
                <ExternalLink className='h-3 w-3' />
                {t('Open Payment Page')}
              </a>
            )}
            <Button variant='ghost' size='sm' onClick={handleReset}>
              {t('Cancel')}
            </Button>
          </div>
        ) : payState === 'success' ? (
          <div className='flex items-center gap-2 text-sm text-green-600'>
            <CheckCircle2 className='h-4 w-4' />
            {t('Payment Successful')}
          </div>
        ) : null}
      </div>
    </TitledCard>
  )
}
