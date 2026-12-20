import type { YctQqLinkScope } from '@ldpass/contracts';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class PrepareQqQuickLinkDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  connectAppId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  unionOpenId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  openId!: string;

  @IsIn(['c2c', 'group'])
  scope!: YctQqLinkScope;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  groupOpenId?: string | null;
}

export class ConfirmQqQuickLinkDto extends PrepareQqQuickLinkDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  token!: string;
}
