import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** paypal.me/<name>, with or without https:// and www. Nothing else. */
export const PAYPAL_ME =
  /^(https?:\/\/)?(www\.)?paypal\.me\/([A-Za-z0-9]{1,20})\/?$/i;

const blankToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() === '' ? null : value;

/** Where the instructor is paid: PayPal.me for buyers, a bank for payouts. */
export class UpdatePayoutSettingsDto {
  @ApiProperty({ example: 'https://paypal.me/yourname', nullable: true })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @Matches(PAYPAL_ME, {
    message:
      'paypalMeUrl must be a paypal.me link, e.g. https://paypal.me/yourname',
  })
  paypalMeUrl?: string | null;

  @ApiProperty({ example: 'Vietcombank', nullable: true })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  bankName?: string | null;

  @ApiProperty({ example: '0123456789', nullable: true })
  @IsOptional()
  @Transform(blankToNull)
  @Matches(/^[0-9 -]{4,50}$/, { message: 'bankAccountNumber must be digits' })
  bankAccountNumber?: string | null;

  @ApiProperty({ example: 'NGUYEN VAN A', nullable: true })
  @IsOptional()
  @Transform(blankToNull)
  @IsString()
  @MaxLength(100)
  bankAccountName?: string | null;
}

/** Instructor confirms the PayPal money arrived, or that it never did. */
export class DecidePaypalOrderDto {
  @ApiProperty({ enum: ['completed', 'failed'] })
  @IsIn(['completed', 'failed'])
  status: 'completed' | 'failed';
}

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Admin records that an instructor's month is settled. */
export class RecordPayoutDto {
  @ApiProperty({ example: '2026-11' })
  @Matches(MONTH, { message: 'month must be YYYY-MM' })
  month: string;

  /** Positive: the platform paid the instructor; negative: they paid us. */
  @ApiProperty({ example: 120.5 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  amount: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
