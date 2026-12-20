import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class RegisterReviewDto {
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  username!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  reviewInfo!: string;
}

export class RegisterServerStartDto {
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  username!: string;

  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(64)
  serverId!: string;
}

export class AdminTokenLoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  token!: string;
}

export class ResubmitReviewDto {
  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  reviewInfo!: string;
}

export class LoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  identifier!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  clientDeviceId?: string;

  @IsOptional()
  @IsIn(['android', 'ios', 'windows', 'macos', 'linux', 'other'])
  deviceSystem?: 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'other';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  deviceLabel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  state?: string;

  @IsOptional()
  @IsBoolean()
  embedded?: boolean;
}

export class LoginRedirectQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  state?: string;

  @IsOptional()
  @IsBoolean()
  embedded?: boolean;
}

export class ClientSessionQueryDto {
  @IsString()
  @MaxLength(80)
  client_id!: string;
}

export class AccountVerificationContextDto extends LoginRedirectQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  purpose?: string;
}

export class AccountVerificationPinDto extends AccountVerificationContextDto {
  @IsString()
  @Matches(/^\d{4,12}$/)
  pin!: string;
}

export class AdminLoginDto extends LoginDto {
  @IsString()
  @Matches(/^\d{4,12}$/)
  secondFactor!: string;
}

export class DeleteAccountDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password?: string;

  /** 无密码账户（QQ 一键开通）用当前用户名确认注销。 */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  confirmUsername?: string;
}

export class SetPinDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @IsString()
  @Matches(/^\d{4,12}$/)
  pin!: string;
}

export class ChangePasswordDto {
  /** 首次设置密码（QQ 一键开通账户）时不填。 */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;

  @IsString()
  @MinLength(8)
  @MaxLength(128)
  nextPassword!: string;
}

export class StartServerAccountRebindDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  serverId!: string;
}

export class UpdateAccountPreferencesDto {
  @IsInt()
  @Min(1)
  @Max(90)
  expirationReminderDays!: number;
}

export class UpdateAccountAvatarDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
