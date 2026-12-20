import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { ldbuildGrantStatuses, ldbuildTiers } from './ldbuild.constants.js';

export class AdminLdbuildGrantsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  keyword?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4)
  take?: string;
}

export class UpdateLdbuildGrantDto {
  @IsIn(ldbuildTiers)
  tier!: (typeof ldbuildTiers)[number];

  @IsOptional()
  @IsIn(ldbuildGrantStatuses)
  status?: (typeof ldbuildGrantStatuses)[number];

  /** 传 null 表示清空 XUID；不传表示保持原值。builder 及以上必须非空。 */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  @Matches(/^\d{6,20}$/, { message: 'XUID 必须是 6~20 位数字。' })
  xuid?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class CreateLdbuildTokenDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}
