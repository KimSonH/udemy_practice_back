export class CreateTransactionDto {
  /** SePay's transaction id, used to drop re-sent webhooks. */
  id: number;
  gateway: string;
  transactionDate: string;
  accountNumber?: string;
  subAccount?: string;

  transferType: 'in' | 'out';
  transferAmount: number;
  accumulated: number;

  code?: string;
  content?: string;
  referenceCode?: string;
  description?: string;
}
