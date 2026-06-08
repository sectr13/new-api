/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useState, useEffect, useCallback } from 'react'
import { Search, ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/status-badge'
import { formatTimestamp } from '../../lib/billing'
import {
  getAdminMntOrders,
  markMntOrderFailed,
  type MntOrderRecord,
  type MntOrderFilter,
} from '../../api'

interface MntOrdersDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const PAGE_SIZE = 20

export function MntOrdersDialog({ open, onOpenChange }: MntOrdersDialogProps) {
  const { t } = useTranslation()

  const [records, setRecords] = useState<MntOrderRecord[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [markingFailed, setMarkingFailed] = useState(false)
  const [confirmTradeNo, setConfirmTradeNo] = useState<string | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<MntOrderRecord | null>(null)
  const [filter, setFilter] = useState<MntOrderFilter>({})
  const [keyword, setKeyword] = useState('')
  const [statusFilter, setStatusFilter] = useState('')

  const totalPages = Math.ceil(total / PAGE_SIZE)

  const fetchOrders = useCallback(async () => {
    if (!open) return
    setLoading(true)
    try {
      const res = await getAdminMntOrders(page, PAGE_SIZE, filter)
      if (res.success) {
        setRecords(res.data ?? [])
        setTotal(res.total ?? 0)
      }
    } finally {
      setLoading(false)
    }
  }, [open, page, filter])

  useEffect(() => {
    fetchOrders()
  }, [fetchOrders])

  const applyFilter = useCallback(() => {
    setPage(1)
    setFilter({ keyword: keyword || undefined, status: statusFilter || undefined })
  }, [keyword, statusFilter])

  const handleMarkFailed = async () => {
    if (!confirmTradeNo) return
    setMarkingFailed(true)
    try {
      const res = await markMntOrderFailed(confirmTradeNo)
      if (res.success) {
        setConfirmTradeNo(null)
        setSelectedRecord(null)
        await fetchOrders()
      }
    } finally {
      setMarkingFailed(false)
    }
  }

  const statusOptions = [
    { value: '', label: t('All') },
    { value: 'pending', label: t('Pending') },
    { value: 'success', label: t('Success') },
    { value: 'failed', label: t('Failed') },
  ]

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className='flex max-h-[calc(100dvh-2rem)] flex-col max-sm:h-dvh max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:p-4 sm:max-w-4xl'>
          <DialogHeader>
            <DialogTitle>{t('MNT Orders')}</DialogTitle>
            <DialogDescription>
              {t('View and manage MNT payment orders')}
            </DialogDescription>
          </DialogHeader>

          <div className='min-h-0 flex-1 space-y-3 sm:space-y-4'>
            {/* Filter Bar */}
            <div className='flex items-center gap-2'>
              <div className='relative flex-1'>
                <Search className='text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2' />
                <Input
                  placeholder={t('Search by order number...')}
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && applyFilter()}
                  className='h-9 pl-10'
                />
              </div>
              <Select
                items={statusOptions}
                value={statusFilter}
                onValueChange={(v) => {
                  setStatusFilter(v ?? '')
                  setPage(1)
                  setFilter({ keyword: keyword || undefined, status: v || undefined })
                }}
              >
                <SelectTrigger className='h-9 w-28'>
                  <SelectValue placeholder={t('All')} />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  <SelectGroup>
                    {statusOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button size='sm' variant='outline' onClick={applyFilter} className='h-9'>
                {t('Search')}
              </Button>
            </div>

            {/* Records List */}
            <ScrollArea className='h-[calc(100dvh-18rem)] pr-3 sm:h-[440px] sm:pr-4'>
              {loading ? (
                <div className='space-y-3'>
                  {Array.from({ length: 5 }).map((_, i) => (
                    <div key={i} className='rounded-lg border p-3 sm:p-4'>
                      <div className='flex items-start justify-between'>
                        <div className='flex-1 space-y-2'>
                          <Skeleton className='h-4 w-48' />
                          <Skeleton className='h-3 w-32' />
                        </div>
                        <Skeleton className='h-5 w-16' />
                      </div>
                    </div>
                  ))}
                </div>
              ) : records.length === 0 ? (
                <div className='text-muted-foreground flex h-[320px] flex-col items-center justify-center text-center'>
                  <p className='text-sm font-medium'>{t('No MNT orders found')}</p>
                </div>
              ) : (
                <div className='space-y-3'>
                  {records.map((record) => (
                    <button
                      key={record.id}
                      type='button'
                      className='hover:bg-muted/50 w-full rounded-lg border p-3 text-left transition-colors sm:p-4'
                      onClick={() =>
                        setSelectedRecord(
                          selectedRecord?.id === record.id ? null : record
                        )
                      }
                    >
                      <div className='flex items-start justify-between gap-2'>
                        <div className='flex-1 space-y-1'>
                          <code className='text-foreground truncate font-mono text-sm'>
                            {record.trade_no}
                          </code>
                          <div className='text-muted-foreground text-xs'>
                            {t('User ID')}: {record.user_id} &middot;{' '}
                            {formatTimestamp(record.create_time)}
                          </div>
                        </div>
                        <StatusBadge
                          label={record.status}
                          variant={
                            record.status === 'success'
                              ? 'success'
                              : record.status === 'failed'
                                ? 'error'
                                : 'warning'
                          }
                          showDot
                          copyable={false}
                        />
                      </div>

                      <div className='mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3'>
                        <div className='space-y-0.5'>
                          <Label className='text-muted-foreground text-xs'>
                            {t('MNT')}
                          </Label>
                          <div className='text-sm font-medium'>
                            {record.amount.toLocaleString()}
                          </div>
                        </div>
                        <div className='space-y-0.5'>
                          <Label className='text-muted-foreground text-xs'>USD</Label>
                          <div className='text-sm font-medium'>
                            {record.money.toFixed(4)}
                          </div>
                        </div>
                      </div>

                      {/* Detail panel — raw_notify + mark-failed button */}
                      {selectedRecord?.id === record.id && (
                        <div className='mt-3 space-y-2 border-t pt-3'>
                          {record.raw_notify && (
                            <div>
                              <Label className='text-muted-foreground mb-1 block text-xs'>
                                {t('Raw Notify')}
                              </Label>
                              <textarea
                                readOnly
                                className='bg-muted w-full rounded p-2 font-mono text-xs'
                                rows={4}
                                value={record.raw_notify}
                              />
                            </div>
                          )}
                          {record.status === 'pending' && (
                            <div className='flex justify-end'>
                              <Button
                                size='sm'
                                variant='destructive'
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setConfirmTradeNo(record.trade_no)
                                }}
                              >
                                {t('Mark as Failed')}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </ScrollArea>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className='flex items-center justify-between text-sm'>
                <span className='text-muted-foreground'>
                  {t('Total')}: {total}
                </span>
                <div className='flex items-center gap-1'>
                  <Button
                    variant='outline'
                    size='icon'
                    className='h-8 w-8'
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                  >
                    <ChevronLeft className='h-4 w-4' />
                  </Button>
                  <span className='px-2'>
                    {page} / {totalPages}
                  </span>
                  <Button
                    variant='outline'
                    size='icon'
                    className='h-8 w-8'
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    <ChevronRight className='h-4 w-4' />
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={!!confirmTradeNo}
        onOpenChange={(open) => !open && setConfirmTradeNo(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Mark Order as Failed')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'This will mark the order as failed without changing user balance. This action cannot be undone.'
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleMarkFailed}
              disabled={markingFailed}
            >
              {markingFailed ? t('Processing...') : t('Confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
